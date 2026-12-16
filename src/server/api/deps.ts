// What the public API, the MCP server and OAuth need from the app.
import type { Context } from 'hono';
import type { Store } from '../store.js';
import type { Tokens } from './tokens.js';

export type ApiDeps = {
  store: Store;
  tokens: Tokens;
  /** Public address of this server, no trailing slash (OYN_PUBLIC_URL, else from the request). */
  baseUrl: (c: Context) => string;
  /** Push a content change made outside live editing into open editors (in place). */
  refresh: (pageId: string) => unknown;
  /** Write live-edited words of a page to storage first, so reads and changes never miss them. */
  flush?: (pageId: string) => unknown;
  beforeEmptyTrash: () => unknown;
};

export type OAuthDeps = ApiDeps & {
  password?: string;
  /** True if this browser is signed in to the app (or no password is set). */
  isSignedIn: (c: Context) => boolean;
};
