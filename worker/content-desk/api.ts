import {
  CONTENT_DESK_API as root,
  CONTENT_DESK_LIMITS as limits,
  CONTENT_DESK_LOCALES,
  CONTENT_DESK_PUBLIC as publicRoot,
  CONTENT_DESK_ROLES,
  type ContentDeskLocale,
} from '../../src/content-desk-contract';
import { contentDeskCookieName } from '../lab-gateway';
import { parseBackup } from './backup';
import { documentHtml, isPublicMedia, publishedPage } from './pages';
import { pngBytes } from './png';
import { DeskError, exact, missing, mutation, revisionConflict, validId, validSlug } from './schema';
import { DeskRepository, hash, isSecret } from './storage';
import { backupWorkspace, execute, findReceipt, selectedRevision, visibleWorkspace } from './workspace';

const privateHeaders = { 'cache-control': 'no-store', 'x-robots-tag': 'noindex, nofollow' };
const htmlPolicy = "default-src 'none'; script-src 'none'; style-src 'unsafe-inline'; img-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";
const json = (body: unknown, status = 200, headers?: Record<string, string>) =>
  Response.json(body, { status, headers: { ...privateHeaders, ...headers } });
const unauthorised = () => new DeskError(401, 'unauthenticated', 'Log in with a valid workspace access key.');
const methodError = () => new DeskError(405, 'method_not_allowed', 'This method is not available for the requested resource.');

function documentResponse(request: Request, content: string) {
  return new Response(request.method === 'HEAD' ? null : content, {
    headers: {
      ...privateHeaders,
      'content-type': 'text/html; charset=utf-8',
      'content-security-policy': htmlPolicy,
    },
  });
}

function mediaResponse(request: Request, data: string) {
  const bytes = pngBytes(data);
  return new Response(request.method === 'HEAD' ? null : bytes, {
    headers: { ...privateHeaders, 'content-type': 'image/png', 'content-length': String(bytes.length) },
  });
}

async function postJson(request: Request) {
  if (request.method !== 'POST') throw methodError();
  if (request.headers.get('origin') !== new URL(request.url).origin) {
    throw new DeskError(403, 'invalid_origin', 'Send the request from the site that opened this workspace.');
  }
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new DeskError(415, 'unsupported_media_type', 'Send an application/json body.');
  }
  const buffer = await request.arrayBuffer();
  if (buffer.byteLength > limits.workspaceBytes + 100) {
    throw new DeskError(413, 'payload_too_large', 'This request exceeds the demonstration size limit.');
  }
  try {
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer)) as unknown;
  } catch {
    throw new DeskError(400, 'invalid_json', 'Send a valid UTF-8 JSON body.');
  }
}

function sessionCookie(request: Request, localDevelopment: boolean, value: string, seconds: number) {
  const cookie = contentDeskCookieName(request, localDevelopment);
  const secure = cookie.startsWith('__Host-') ? ' Secure;' : '';
  return `${cookie}=${value}; Path=/;${secure} HttpOnly; SameSite=Strict; Max-Age=${seconds}`;
}

function isLocale(value: string): value is ContentDeskLocale {
  return CONTENT_DESK_LOCALES.some(locale => locale === value);
}

async function publicRequest(request: Request, repo: DeskRepository, path: string) {
  if (request.method !== 'GET' && request.method !== 'HEAD') throw methodError();
  const parts = path.slice(publicRoot.length + 1).split('/');
  const [workspaceId, locale, target] = parts;
  if (parts.length !== 3 || !validId(workspaceId) ||
      (locale === 'media' ? !validId(target) : !isLocale(locale) || !validSlug(target))) throw missing();
  const row = await repo.workspace(workspaceId);
  if (!row) throw missing();
  const { state } = row;
  if (locale === 'media') {
    if (!isPublicMedia(state, target)) throw missing();
    const media = state.media.find(item => item.id === target);
    if (!media) throw missing();
    return mediaResponse(request, media.data);
  }
  if (!isLocale(locale)) throw missing();
  const page = publishedPage(state, target);
  if (!page) throw missing();
  return documentResponse(request, documentHtml(state, page.document, page.revision, locale));
}

// labGateway removes caller-supplied internal headers and forwards only the namespace's cookie.
export async function contentDeskApi(request: Request, db: D1Database, localDevelopment = false): Promise<Response> {
  const path = new URL(request.url).pathname;
  const cookie = request.headers.get('x-lab-session');
  const repo = new DeskRepository(db);
  try {
    if (path.startsWith(publicRoot + '/')) return await publicRequest(request, repo, path);
    if (path === root + '/workspaces') {
      exact(await postJson(request));
      return json(await repo.create(), 201);
    }
    if (path === root + '/restore') {
      const { backup } = exact(await postJson(request), 'backup');
      return json(await repo.create(await parseBackup(backup)), 201);
    }
    if (path === root + '/login') {
      const { workspaceId, key } = exact(await postJson(request), 'workspaceId', 'key');
      if (!validId(workspaceId) || !isSecret(key)) throw unauthorised();
      const [row, keyHash] = await Promise.all([repo.workspace(workspaceId), hash(key)]);
      const role = row && CONTENT_DESK_ROLES.find(candidate => row.state.keyHashes[candidate] === keyHash);
      if (!row || !role) throw unauthorised();
      const token = await repo.issueSession(row, role, cookie);
      const seconds = Math.max(0, Math.floor((Date.parse(row.state.expiresAt) - Date.now()) / 1000));
      return json({ workspace: visibleWorkspace(row.state), role }, 200, {
        'set-cookie': sessionCookie(request, localDevelopment, token, seconds),
      });
    }
    if (path === root + '/logout') {
      exact(await postJson(request));
      await repo.endSession(cookie);
      return new Response(null, { status: 204, headers: { ...privateHeaders, 'set-cookie': sessionCookie(request, localDevelopment, '', 0) } });
    }

    const session = await repo.session(cookie);
    if (!session) throw unauthorised();
    const isSession = path === root + '/session';
    const prefix = root + '/workspaces/';
    if (!isSession && !path.startsWith(prefix)) throw missing();
    const [workspaceId, resource, ...parts] = isSession ? [session.workspaceId] : path.slice(prefix.length).split('/');
    if (workspaceId !== session.workspaceId) throw missing();
    const row = await repo.workspace(workspaceId);
    if (!row) throw unauthorised();
    const { state } = row;
    const { role } = session;
    if (!resource && parts.length === 0) {
      if (request.method !== 'GET') throw methodError();
      return json({ workspace: visibleWorkspace(state), role });
    }
    if (resource === 'commands' && parts.length === 0) {
      const input = mutation(await postJson(request));
      const fingerprint = await hash(JSON.stringify(input));
      const receipt = findReceipt(state, role, input.operationId, fingerprint);
      if (receipt) return json({ workspace: visibleWorkspace(state), role, replayed: true, operationVersion: receipt.version });
      const next = await execute(state, role, input, fingerprint, new Date(Date.now()).toISOString());
      if (await repo.replace(row, next)) {
        return json({ workspace: visibleWorkspace(next), role, replayed: false, operationVersion: next.version });
      }
      const latest = await repo.workspace(workspaceId);
      if (!latest) throw missing();
      const replay = findReceipt(latest.state, role, input.operationId, fingerprint);
      if (replay) return json({ workspace: visibleWorkspace(latest.state), role, replayed: true, operationVersion: replay.version });
      throw revisionConflict();
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') throw methodError();
    if (resource === 'backup' && parts.length === 0) {
      if (request.method !== 'GET') throw methodError();
      if (role !== 'publisher') throw new DeskError(403, 'role_forbidden', 'Only the publisher can export the workspace backup.');
      return json(backupWorkspace(state), 200, { 'content-disposition': 'attachment; filename="content-desk-backup.json"' });
    }
    if (resource === 'preview' && parts.length === 3) {
      const [documentId, revisionNumber, locale] = parts;
      if (!validId(documentId) || !isLocale(locale) || !/^\d{1,2}$/.test(revisionNumber)) throw missing();
      const document = state.documents.find(item => item.id === documentId);
      const revision = document && selectedRevision(document, Number(revisionNumber));
      if (!document || !revision) throw missing();
      return documentResponse(request, documentHtml(state, document, revision, locale, true));
    }
    if (resource === 'media' && parts.length === 1 && validId(parts[0])) {
      const media = state.media.find(item => item.id === parts[0]);
      if (media) return mediaResponse(request, media.data);
    }
    throw missing();
  } catch (error) {
    if (!(error instanceof DeskError)) throw error;
    return json({ error: { code: error.code, message: error.message } }, error.status);
  }
}
