// OAuth 2.1 authorization server so Claude and ChatGPT can sign in to this server. (Being written.)
import type { Hono } from 'hono';
import type { OAuthDeps } from './deps.js';

export function oauthRoutes(_app: Hono, _deps: OAuthDeps) {}
