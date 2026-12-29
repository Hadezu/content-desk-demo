import { CONTENT_DESK_API, CONTENT_DESK_PUBLIC, CONTENT_DESK_LIMITS } from '../src/content-desk-contract';
import { contentDeskApi } from './content-desk/api';
import { labGateway } from './lab-gateway';

const shellPaths = new Set([
  '/', '/en', '/projects', '/en/projects', '/content-desk', '/en/content-desk',
  '/projects/content-desk', '/en/projects/content-desk',
]);
const policy = [
  "default-src 'self'", "base-uri 'none'", "object-src 'none'", "frame-ancestors 'none'",
  "form-action 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data:", "connect-src 'self'",
].join('; ');

async function route(request: Request, env: Env) {
  const url = new URL(request.url);
  if (url.pathname.startsWith(CONTENT_DESK_API + '/') || url.pathname.startsWith(CONTENT_DESK_PUBLIC + '/')) {
    return labGateway(request, {
      LAB_READS: env.LAB_READS,
      LAB_MUTATIONS: env.LAB_MUTATIONS,
      LAB_API: { fetch: internal => contentDeskApi(internal, env.DB, import.meta.env.DEV) },
    }, import.meta.env.DEV, 'content-desk');
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    return new Response('Method not allowed', { status: 405, headers: { allow: 'GET, HEAD' } });
  }
  const path = url.pathname.replace(/\/+$/, '') || '/';
  return env.ASSETS.fetch(shellPaths.has(path) ? new Request(new URL('/', url), request) : request);
}

export default {
  async fetch(request: Request, env: Env, _context?: ExecutionContext) {
    const response = await route(request, env);
    const headers = new Headers(response.headers);
    headers.set('x-content-type-options', 'nosniff');
    headers.set('x-frame-options', 'DENY');
    headers.set('referrer-policy', 'strict-origin-when-cross-origin');
    headers.set('permissions-policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()');
    headers.set('cross-origin-opener-policy', 'same-origin');
    if ((!import.meta.env.DEV || new URL(request.url).protocol === 'https:') && !headers.has('content-security-policy')) {
      headers.set('content-security-policy', policy);
    }
    return new Response(response.body, { status: response.status, headers });
  },
  async scheduled(_event, env) {
    const cutoff = Math.floor(Date.now() / 1000) - CONTENT_DESK_LIMITS.lifetimeSeconds;
    await env.DB.prepare("DELETE FROM demo_runs WHERE created_at<=? AND lab IN ('content-desk','content-desk-session')")
      .bind(cutoff).run();
  },
} satisfies ExportedHandler<Env>;
