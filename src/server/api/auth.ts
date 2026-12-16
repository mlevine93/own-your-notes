// Bearer-token check shared by the REST API and the MCP server, plus CORS for apps that run in a browser.
// Tokens are never accepted in the URL, only in the Authorization header.
import type { Context } from 'hono';
import type { ApiDeps } from './deps.js';
import type { Caller } from './tokens.js';
import { unauthorized } from './oauth.js';

export const CORS_HEADERS: Record<string, string> = {
  'Access-Control-Allow-Origin': '*', // safe: access needs a bearer token, never a cookie
  'Access-Control-Allow-Headers': 'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID',
  'Access-Control-Allow-Methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'Access-Control-Expose-Headers': 'WWW-Authenticate, Mcp-Session-Id, MCP-Protocol-Version',
  'Access-Control-Max-Age': '600',
};

export function cors(c: Context) {
  for (const [k, v] of Object.entries(CORS_HEADERS)) c.header(k, v);
}

export function bearer(c: Context): string | null {
  const h = c.req.header('authorization') ?? '';
  const m = h.match(/^Bearer\s+(\S+)\s*$/i);
  return m ? m[1] : null;
}

/** The caller, or a Response to send back (401 that starts sign-in). */
export function authenticate(c: Context, deps: ApiDeps): Caller | Response {
  const t = bearer(c);
  const caller = t ? deps.tokens.verify(t) : null;
  if (!caller) {
    cors(c);
    return unauthorized(c, deps.baseUrl(c));
  }
  return caller;
}
