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
  /** Set when changes are refused for everyone (hosted: the plan ended). Returns the reason, else null. */
  readOnly?: () => string | null;
};

export type OAuthDeps = ApiDeps & {
  password?: string;
  /** The person signed in to the app in this browser (or 'owner' when no password is set), else null. */
  signedInUser: (c: Context) => string | null;
  /** True while the app password (not accounts) is how the owner signs in, so the consent page may ask for it. */
  passwordSignIn: () => boolean;
  /** Wrong-password limit shared with the app's sign-in (minutes to wait, 0 = go ahead). */
  passwordWait?: (c: Context) => number;
  passwordFailed?: (c: Context) => void;
};
