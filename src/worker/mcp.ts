// Remote MCP server (Streamable HTTP, stateless JSON responses).
// Tools are generated from the same OpenAPI document the GUI's API is described by, and each
// call is dispatched through the normal HTTP routes with the caller's own credentials, so an
// agent can never do anything the REST API would refuse, and the GUI cannot do anything an
// agent lacks a tool for (except actions deliberately marked session-only).
import type { OpenAPIHono } from '@hono/zod-openapi';
import type { Env, HonoEnv } from './types';
import { authenticate } from './lib/auth';
import { sha256Hex } from './lib/crypto';

const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_RESULT_CHARS = 100_000;

type Json = Record<string, any>;

interface Tool {
  name: string;
  description: string;
  inputSchema: Json;
  annotations: Json;
  method: string;
  path: string;
  pathParams: string[];
  queryParams: string[];
  bodyProps: string[];
}

function deref(node: any, doc: Json, depth = 0): any {
  if (depth > 8 || node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) return node.map((n) => deref(n, doc, depth + 1));
  if (typeof node.$ref === 'string') {
    const name = node.$ref.split('/').pop()!;
    return deref(doc.components?.schemas?.[name] ?? {}, doc, depth + 1);
  }
  const out: Json = {};
  for (const [k, v] of Object.entries(node)) out[k] = deref(v, doc, depth + 1);
  return out;
}

let toolCache: Tool[] | null = null;

export function buildTools(doc: Json): Tool[] {
  const tools: Tool[] = [];
  for (const [path, item] of Object.entries<Json>(doc.paths ?? {})) {
    for (const method of ['get', 'post', 'put', 'patch', 'delete']) {
      const op = item[method];
      if (!op || op['x-mcp'] === false || !op.operationId) continue;
      if (Array.isArray(op.security) && op.security.length === 0) continue; // public routes
      const properties: Json = {};
      const required: string[] = [];
      const pathParams: string[] = [];
      const queryParams: string[] = [];
      for (const p of [...(item.parameters ?? []), ...(op.parameters ?? [])]) {
        if (p.in !== 'path' && p.in !== 'query') continue;
        const schema = deref(p.schema ?? {}, doc);
        if (p.description) schema.description = p.description;
        properties[p.name] = schema;
        if (p.required) required.push(p.name);
        (p.in === 'path' ? pathParams : queryParams).push(p.name);
      }
      const bodyProps: string[] = [];
      const bodySchema = op.requestBody?.content?.['application/json']?.schema;
      if (bodySchema) {
        const b = deref(bodySchema, doc);
        for (const [k, v] of Object.entries<Json>(b.properties ?? {})) {
          properties[k] = v;
          bodyProps.push(k);
        }
        for (const r of b.required ?? []) required.push(r);
      }
      const desc = [op.summary, op.description].filter(Boolean).join('. ');
      tools.push({
        name: op.operationId,
        description: desc,
        inputSchema: { type: 'object', properties, ...(required.length ? { required } : {}), additionalProperties: false },
        annotations: {
          readOnlyHint: method === 'get',
          destructiveHint: method === 'delete',
          idempotentHint: method !== 'post',
        },
        method: method.toUpperCase(),
        path,
        pathParams,
        queryParams,
        bodyProps,
      });
    }
  }
  return tools;
}

const rpcError = (id: unknown, code: number, message: string) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
const rpcOk = (id: unknown, result: unknown) => ({ jsonrpc: '2.0', id, result });

export async function handleMcp(
  req: Request,
  env: Env,
  ctx: ExecutionContext,
  app: OpenAPIHono<HonoEnv>,
  doc: () => Json,
): Promise<Response> {
  const headers = { 'Content-Type': 'application/json' };
  if (req.method !== 'POST') return new Response('MCP endpoint accepts POST only', { status: 405, headers: { Allow: 'POST' } });

  // Reject unauthenticated callers up front so the endpoint reveals nothing.
  try {
    await authenticate({ req: { header: (n: string) => req.headers.get(n) ?? undefined }, env, executionCtx: ctx, get: () => undefined } as any);
  } catch {
    return new Response(JSON.stringify(rpcError(null, -32001, 'Unauthorized: send Authorization: Bearer <API token>')), {
      status: 401,
      headers: { ...headers, 'WWW-Authenticate': 'Bearer realm="metrix"' },
    });
  }

  let msg: any;
  try {
    msg = await req.json();
  } catch {
    return new Response(JSON.stringify(rpcError(null, -32700, 'Parse error')), { status: 400, headers });
  }
  if (Array.isArray(msg)) return new Response(JSON.stringify(rpcError(null, -32600, 'Batches are not supported')), { status: 400, headers });
  const { id, method, params } = msg ?? {};
  if (id === undefined) return new Response(null, { status: 202 }); // notification

  switch (method) {
    case 'initialize': {
      const wanted = params?.protocolVersion;
      return json(
        rpcOk(id, {
          protocolVersion: PROTOCOL_VERSIONS.includes(wanted) ? wanted : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: 'metrix', version: '1.0.0' },
          instructions:
            'Metrix is an Aptabase-compatible analytics server. Call getMe first to see your permissions and apps, then listApps. Time values are epoch milliseconds unless a parameter says ISO 8601.',
        }),
      );
    }
    case 'ping':
      return json(rpcOk(id, {}));
    case 'tools/list': {
      toolCache ??= buildTools(doc());
      return json(rpcOk(id, { tools: toolCache.map((t) => ({ name: t.name, description: t.description, inputSchema: t.inputSchema, annotations: t.annotations })) }));
    }
    case 'tools/call': {
      toolCache ??= buildTools(doc());
      const tool = toolCache.find((t) => t.name === params?.name);
      if (!tool) return json(rpcError(id, -32602, `Unknown tool: ${params?.name}`));
      const args: Json = params?.arguments ?? {};
      let path = tool.path;
      for (const p of tool.pathParams) {
        if (args[p] === undefined) return json(rpcOk(id, toolText(`Missing required argument: ${p}`, true)));
        path = path.replace(`{${p}}`, encodeURIComponent(String(args[p])));
      }
      const qs = new URLSearchParams();
      for (const q of tool.queryParams) if (args[q] !== undefined) qs.set(q, String(args[q]));
      const body: Json = {};
      for (const b of tool.bodyProps) if (args[b] !== undefined) body[b] = args[b];
      const h = new Headers();
      const authz = req.headers.get('Authorization');
      if (authz) h.set('Authorization', authz);
      if (tool.bodyProps.length) h.set('Content-Type', 'application/json');
      const inner = new Request(`https://internal${path}${qs.size ? `?${qs}` : ''}`, {
        method: tool.method,
        headers: h,
        body: tool.bodyProps.length ? JSON.stringify(body) : undefined,
      });
      const res = await app.fetch(inner, env, ctx);
      let text = await res.text();
      if (text.length > MAX_RESULT_CHARS) text = text.slice(0, MAX_RESULT_CHARS) + `\n... truncated (${text.length} chars). Use limit/offset or narrower filters.`;
      return json(rpcOk(id, toolText(text || '(empty)', res.status >= 400)));
    }
    default:
      return json(rpcError(id, -32601, `Method not found: ${method}`));
  }
}

const toolText = (text: string, isError: boolean) => ({ content: [{ type: 'text', text }], isError });
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });

// Used by tests to confirm tool listing is stable across instances.
export const _hash = sha256Hex;
