import { createRoute, OpenAPIHono, z, type RouteConfig } from '@hono/zod-openapi';
import type { HonoEnv } from '../types';
import { authMiddleware } from '../lib/auth';

export { z };

export const ErrorSchema = z
  .object({ error: z.object({ code: z.string(), message: z.string(), issues: z.array(z.any()).optional() }) })
  .openapi('Error');

export function newRouter() {
  return new OpenAPIHono<HonoEnv>({
    defaultHook: (result, c) => {
      if (!result.success) {
        return c.json(
          { error: { code: 'validation_error', message: 'Request validation failed', issues: result.error.issues } },
          400,
        );
      }
    },
  });
}

export const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { 'application/json': { schema } },
  required: true as const,
});

export const jsonOk = <T extends z.ZodType>(schema: T, description = 'OK') => ({
  200: { description, content: { 'application/json': { schema } } },
});

const errors = {
  400: { description: 'Validation error', content: { 'application/json': { schema: ErrorSchema } } },
  401: { description: 'Missing or invalid credentials', content: { 'application/json': { schema: ErrorSchema } } },
  403: { description: 'Not allowed', content: { 'application/json': { schema: ErrorSchema } } },
  404: { description: 'Not found', content: { 'application/json': { schema: ErrorSchema } } },
};

/**
 * Declares an authenticated API route. `mcp: false` keeps it out of the MCP tool list
 * (reserved for session-only actions such as minting API tokens). `public: true` skips auth.
 */
export function api<R extends RouteConfig & { mcp?: boolean; public?: boolean }>(cfg: R) {
  const { mcp, public: isPublic, ...rest } = cfg as any;
  return createRoute({
    ...rest,
    security: isPublic ? [] : [{ bearerAuth: [] }, { cookieAuth: [] }],
    responses: { ...rest.responses, ...(isPublic ? {} : { 401: errors[401] }), 400: errors[400], 403: errors[403], 404: errors[404] },
    middleware: isPublic ? [] : [authMiddleware],
    ...(mcp === false ? { 'x-mcp': false } : {}),
  }) as unknown as R & { getRoutingPath(): string };
}

export const AppIdParam = z.object({
  appId: z.string().openapi({ param: { name: 'appId', in: 'path' }, example: 'app_k3j4h5g6f7d8s9a0' }),
});

export const Pagination = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50).openapi({ description: 'Page size (1-500).' }),
  offset: z.coerce.number().int().min(0).default(0),
});
