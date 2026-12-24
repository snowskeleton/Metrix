import type { SessionInfo } from './lib/session';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  /** One-time secret that authorises creating the first owner via POST /api/v1/setup. */
  BOOTSTRAP_TOKEN?: string;
}

export type GlobalRole = 'owner' | 'admin' | 'member';
export type AppRole = 'admin' | 'editor' | 'viewer';

export interface UserRow {
  id: string;
  email: string;
  name: string;
  role: GlobalRole;
  disabled: number;
  created_at: number;
}

export interface Auth {
  user: UserRow;
  /** Set when the caller authenticated with an API token. */
  token?: { id: string; scopes: string[]; appId: string | null };
  /** Set when the caller authenticated with a login session. */
  session?: SessionInfo;
}

export type HonoEnv = {
  Bindings: Env;
  Variables: { auth: Auth };
};
