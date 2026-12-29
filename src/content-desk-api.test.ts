import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import worker from '../worker';
import {
  CONTENT_DESK_API as root,
  contentDeskMediaPath,
  contentDeskPreviewPath,
  contentDeskPublicMediaPath,
  contentDeskPublicPath,
  contentDeskWorkspacePath,
  type ContentDeskBackup,
  type ContentDeskCommand,
  type ContentDeskCommandResult,
  type ContentDeskCreated,
  type ContentDeskRole,
} from './content-desk-contract';

const origin = 'https://work.matiushkin.com';
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGOQyE3+DwADcQHoR5Ql4QAAAABJRU5ErkJggg==';
const allow = { limit: async () => ({ success: true }) };

describe('Content Desk via Worker and SQLite', () => {
  let sqlite: DatabaseSync;
  let env: Pick<Env, 'DB' | 'LAB_READS' | 'LAB_MUTATIONS'>;
  let now: number;

  beforeEach(() => {
    now = Date.UTC(2026, 11, 29);
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    sqlite = new DatabaseSync(':memory:');
    sqlite.exec(readFileSync(new URL('../backend/cloudflare/migrations/0001_demo_runs.sql', import.meta.url), 'utf8'));
    const DB = {
      prepare(sql: string) {
        const statement = sqlite.prepare(sql);
        return {
          bind(...args: Array<string | number>) {
            return {
              async first() { return statement.get(...args) ?? null; },
              async run() {
                const { changes } = statement.run(...args);
                return { success: true, meta: { changes: Number(changes) } };
              },
            };
          },
        };
      },
    } as D1Database;
    env = { DB, LAB_READS: allow, LAB_MUTATIONS: allow };
  });

  afterEach(() => {
    sqlite.close();
    vi.restoreAllMocks();
  });

  function fetch(path: string, method: 'GET' | 'POST' = 'GET', body?: unknown, cookie?: string, override?: HeadersInit) {
    const headers = new Headers(method === 'POST' ? { origin, 'content-type': 'application/json' } : undefined);
    if (cookie) headers.set('cookie', cookie);
    new Headers(override).forEach((value, name) => headers.set(name, value));
    return worker.fetch(new Request(origin + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) }), env as Env, {} as ExecutionContext);
  }

  async function create() {
    const response = await fetch(root + '/workspaces', 'POST', {});
    expect(response.status).toBe(201);
    return await response.json() as ContentDeskCreated;
  }

  async function login(created: ContentDeskCreated, role: ContentDeskRole, cookie?: string) {
    const response = await fetch(root + '/login', 'POST', { workspaceId: created.workspace.id, key: created.credentials[role] }, cookie);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ role, workspace: { id: created.workspace.id } });
    expect(response.headers.get('set-cookie')).toContain('HttpOnly');
    return response.headers.get('set-cookie')!.split(';')[0];
  }

  async function command(id: string, cookie: string, command: ContentDeskCommand, expectedVersion: number, operationId = 'operation-' + expectedVersion) {
    return fetch(contentDeskWorkspacePath(id) + '/commands', 'POST', { operationId, expectedVersion, command }, cookie);
  }

  it('uses separate trusted identities and rejects missing, forged, wrong and expired access', async () => {
    const home = await create();
    const other = await create();
    const editor = await login(home, 'editor');
    const { workspace: { id, documents } } = home;
    expect(new Set(Object.values(home.credentials)).size).toBe(3);
    expect((await fetch(root + '/login', 'POST', { workspaceId: id, key: '0'.repeat(64) })).status).toBe(401);
    expect((await fetch(root + '/login', 'POST', { workspaceId: other.workspace.id, key: home.credentials.editor })).status).toBe(401);
    expect((await fetch(root + '/session', 'GET', undefined, undefined, { 'x-lab-session': editor.split('=')[1] })).status).toBe(401);
    expect((await fetch(contentDeskWorkspacePath(other.workspace.id), 'GET', undefined, editor)).status).toBe(404);
    expect((await command(id, editor, { type: 'approve', documentId: documents[0].id, revision: 2 }, 0)).status).toBe(403);
    expect((await fetch(contentDeskWorkspacePath(id) + '/backup', 'GET', undefined, editor)).status).toBe(403);
    const serialized = sqlite.prepare('SELECT report FROM demo_runs').all().map(row => row.report).join('');
    for (const key of [...Object.values(home.credentials), editor.split('=')[1]]) expect(serialized).not.toContain(key);
    now += 86_400_000;
    expect((await fetch(root + '/session', 'GET', undefined, editor)).status).toBe(401);
    expect((await fetch(contentDeskPublicPath(id, 'en', 'safe-csv-import'))).status).toBe(404);
  });

  it('rotates one browser session repeatedly without consuming other sessions or capacity', async () => {
    const home = await create();
    const otherBrowser = await login(home, 'reviewer');
    let active = await login(home, 'editor');
    const { id } = home.workspace;
    for (let count = 0; count < 30; count++) {
      const prior = active;
      active = await login(home, count % 2 ? 'editor' : 'publisher', prior);
      expect((await fetch(root + '/session', 'GET', undefined, prior)).status).toBe(401);
    }

    const wrong = await fetch(root + '/login', 'POST', { workspaceId: id, key: '0'.repeat(64) }, active);
    expect(wrong.status).toBe(401);
    expect(wrong.headers.get('set-cookie')).toBeNull();
    expect(await (await fetch(root + '/session', 'GET', undefined, active)).json()).toMatchObject({ role: 'editor' });
    expect(await (await fetch(root + '/session', 'GET', undefined, otherBrowser)).json()).toMatchObject({ role: 'reviewer' });

    const competing = await Promise.all(['publisher', 'reviewer'].map(role => fetch(
      root + '/login', 'POST', { workspaceId: id, key: home.credentials[role as ContentDeskRole] }, active,
    )));
    expect(competing.map(response => response.status).sort()).toEqual([200, 409]);
    const rejection = competing.find(response => response.status === 409)!;
    expect(rejection.headers.get('set-cookie')).toBeNull();
    expect(await rejection.json()).toMatchObject({ error: { code: 'session_changed' } });
    expect(sqlite.prepare("SELECT count(*) n FROM demo_runs WHERE session_id=? AND lab='content-desk-session'").get(id)?.n).toBe(2);
    const current = competing.find(response => response.ok)!.headers.get('set-cookie')!.split(';')[0];
    expect((await fetch(root + '/logout', 'POST', {}, active)).status).toBe(204);
    expect((await fetch(root + '/session', 'GET', undefined, current)).status).toBe(200);
  }, 15_000);

  it('isolates preview and media, requires the exact approval and rolls back a public revision', async () => {
    const home = await create();
    const [editor, reviewer, publisher] = await Promise.all(['editor', 'reviewer', 'publisher'].map(role => login(home, role as ContentDeskRole)));
    const { id, documents: [doc] } = home.workspace;
    const publicPage = contentDeskPublicPath(id, 'en', 'safe-csv-import');
    const original = await (await fetch(publicPage)).text();
    expect(original).toContain(doc.revisions[0].content.translations.en.title);
    const upload = await command(id, editor, { type: 'upload_media', filename: 'map.png', alt: 'Synthetic process map', data: png }, 0);
    expect(upload.status).toBe(200);
    const { workspace: uploaded } = await upload.json() as ContentDeskCommandResult;
    const mediaId = uploaded.media.at(-1)!.id;
    const content = structuredClone(doc.revisions[1].content);
    content.translations.en.title = 'Reviewed <stage> and intake';
    content.translations.en.blocks.push({ type: 'image', mediaId, alt: 'Approved diagram' });
    expect((await command(id, editor, { type: 'edit', documentId: doc.id, revision: 2, content }, 1)).status).toBe(200);
    const privatePage = contentDeskPreviewPath(id, doc.id, 3, 'en');
    expect((await fetch(privatePage)).status).toBe(401);
    const preview = await fetch(privatePage, 'GET', undefined, reviewer);
    expect(await preview.text()).toContain('Reviewed &lt;stage&gt; and intake');
    expect((await fetch(contentDeskMediaPath(id, mediaId), 'GET', undefined, reviewer)).status).toBe(200);
    expect((await fetch(contentDeskPublicMediaPath(id, mediaId))).status).toBe(404);
    expect(await (await fetch(publicPage)).text()).toBe(original);
    expect((await command(id, editor, { type: 'submit', documentId: doc.id, revision: 3 }, 2)).status).toBe(200);
    expect((await command(id, reviewer, { type: 'reject', documentId: doc.id, revision: 3, note: 'Clarify the procedure.' }, 3)).status).toBe(200);
    expect((await command(id, publisher, { type: 'publish', documentId: doc.id, revision: 3 }, 4)).status).toBe(409);
    expect((await command(id, editor, { type: 'edit', documentId: doc.id, revision: 3, content }, 4)).status).toBe(200);
    expect((await command(id, editor, { type: 'submit', documentId: doc.id, revision: 4 }, 5)).status).toBe(200);
    expect((await command(id, reviewer, { type: 'approve', documentId: doc.id, revision: 3 }, 6)).status).toBe(409);
    expect((await command(id, reviewer, { type: 'approve', documentId: doc.id, revision: 4 }, 6)).status).toBe(200);
    expect((await command(id, reviewer, { type: 'publish', documentId: doc.id, revision: 4 }, 7)).status).toBe(403);
    const publish: ContentDeskCommand = { type: 'publish', documentId: doc.id, revision: 4 };
    const replies = await Promise.all([command(id, publisher, publish, 7), command(id, publisher, publish, 7)]);
    expect(replies.map(response => response.status)).toEqual([200, 200]);
    const accepted = await Promise.all(replies.map(response => response.json() as Promise<ContentDeskCommandResult>));
    expect(accepted.map(result => result.replayed).sort()).toEqual([false, true]);
    const changedIdentity = await command(id, publisher, { ...publish, revision: 1 }, 7);
    expect(await changedIdentity.json()).toMatchObject({ error: { code: 'operation_conflict' } });
    expect(await (await fetch(publicPage)).text()).toContain('alt="Approved diagram"');
    expect(await (await fetch(contentDeskPublicMediaPath(id, mediaId))).arrayBuffer()).toEqual(Uint8Array.from(atob(png), char => char.charCodeAt(0)).buffer);
    const rollback = await command(id, publisher, { type: 'rollback', documentId: doc.id, revision: 1 }, 8);
    expect(rollback.status).toBe(200);
    expect(await (await fetch(publicPage)).text()).toBe(original);
    const restored = await rollback.json() as ContentDeskCommandResult;
    expect(restored.workspace.audit.filter(event => event.action === 'publish')).toHaveLength(1);
    expect(restored.workspace.audit.at(-1)?.action).toBe('rollback');
    expect((await fetch(contentDeskPublicMediaPath(id, mediaId))).status).toBe(404);
  });

  it('rejects invalid graph, media and stale operations without writing', async () => {
    const home = await create();
    const editor = await login(home, 'editor');
    const { id, documents: [doc] } = home.workspace;
    const read = () => sqlite.prepare("SELECT report FROM demo_runs WHERE lab='content-desk'").get()?.report;
    const before = read();
    for (const payload of [
      { ...doc.revisions[1].content, slug: '../outside' },
      { ...doc.revisions[1].content, parentId: doc.id },
      { ...doc.revisions[1].content, parentId: crypto.randomUUID() },
    ]) expect((await command(id, editor, { type: 'edit', documentId: doc.id, revision: 2, content: payload }, 0)).status).toBe(422);
    expect((await command(id, editor, { type: 'upload_media', filename: 'bad.png', alt: 'Bad image', data: png.slice(0, -8) + 'AAAAAAAA' }, 0)).status).toBe(422);
    expect((await command(id, editor, { type: 'upload_media', filename: 'bad.png', alt: '', data: png }, 0)).status).toBe(422);
    expect((await command(id, editor, { type: 'submit', documentId: doc.id, revision: 2 }, 8)).status).toBe(409);
    expect(read()).toBe(before);
  });

  it('withdrawal removes approval and publishing still requires the reviewer', async () => {
    const home = await create();
    const editor = await login(home, 'editor');
    const reviewer = await login(home, 'reviewer');
    const publisher = await login(home, 'publisher');
    const { id, documents: [doc] } = home.workspace;
    const transition = (type: 'submit' | 'approve' | 'withdraw' | 'publish', actor: string, version: number) =>
      command(id, actor, { type, documentId: doc.id, revision: 2 }, version);
    expect((await transition('submit', editor, 0)).status).toBe(200);
    expect((await transition('approve', reviewer, 1)).status).toBe(200);
    expect((await transition('withdraw', editor, 2)).status).toBe(200);
    expect((await transition('publish', publisher, 3)).status).toBe(409);
    expect((await transition('approve', reviewer, 3)).status).toBe(409);
    expect((await transition('submit', editor, 3)).status).toBe(200);
    expect((await transition('approve', reviewer, 4)).status).toBe(200);
    expect((await transition('publish', publisher, 5)).status).toBe(200);
    const logout = await fetch(root + '/logout', 'POST', {}, publisher);
    expect(logout.status).toBe(204);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    expect((await fetch(root + '/session', 'GET', undefined, publisher)).status).toBe(401);
  });

  it('exports a credential-free snapshot and restores fresh identities and public output atomically', async () => {
    const home = await create();
    const publisher = await login(home, 'publisher');
    const { id } = home.workspace;
    const backupResponse = await fetch(contentDeskWorkspacePath(id) + '/backup', 'GET', undefined, publisher);
    expect(backupResponse.status).toBe(200);
    const backupText = await backupResponse.text();
    for (const key of [...Object.values(home.credentials), publisher.split('=')[1]]) expect(backupText).not.toContain(key);
    const backup = JSON.parse(backupText) as ContentDeskBackup;
    const count = () => sqlite.prepare("SELECT count(*) n FROM demo_runs WHERE lab='content-desk'").get()?.n;
    const failed = await fetch(root + '/restore', 'POST', { backup: { ...backup, documents: [{ ...backup.documents[0], publishedRevision: 99 }] } });
    expect(failed.status).toBe(422);
    expect(count()).toBe(1);
    const response = await fetch(root + '/restore', 'POST', { backup });
    expect(response.status).toBe(201);
    const copy = await response.json() as ContentDeskCreated;
    expect(copy.workspace.id).not.toBe(id);
    expect(copy.credentials).not.toEqual(home.credentials);
    expect(copy.workspace.audit.at(-1)).toMatchObject({ source: 'server', action: 'restore_workspace', actor: 'system' });
    expect(copy.workspace.audit.slice(0, -1).every(event => event.source === 'imported')).toBe(true);
    const currentSlug = home.workspace.documents[0].revisions[0].content.slug;
    const original = await (await fetch(contentDeskPublicPath(id, 'en', currentSlug))).text();
    const restored = await (await fetch(contentDeskPublicPath(copy.workspace.id, 'en', currentSlug))).text();
    expect(restored.replaceAll(copy.workspace.id, id)).toBe(original);
    expect((await fetch(contentDeskWorkspacePath(copy.workspace.id), 'GET', undefined, publisher)).status).toBe(404);
    const activeApproval = structuredClone(backup);
    activeApproval.documents[0].status = 'approved';
    const restoredApproval = await fetch(root + '/restore', 'POST', { backup: activeApproval });
    expect(restoredApproval.status).toBe(201);
    const reviewCopy = await restoredApproval.json() as ContentDeskCreated;
    expect(reviewCopy.workspace.documents[0].status).toBe('draft');
    const newPublisher = await login(reviewCopy, 'publisher');
    const [newDocument] = reviewCopy.workspace.documents;
    expect((await command(reviewCopy.workspace.id, newPublisher, { type: 'publish', documentId: newDocument.id, revision: newDocument.currentRevision }, 0)).status).toBe(409);
  });

  it('rejects imported audit events with fabricated actions, actors, notes or publication references', async () => {
    const home = await create();
    const publisher = await login(home, 'publisher');
    const { id, documents: [doc] } = home.workspace;
    const backup = await (await fetch(contentDeskWorkspacePath(id) + '/backup', 'GET', undefined, publisher)).json() as ContentDeskBackup;
    const genesis = backup.audit[0];
    const cases: ContentDeskBackup['audit'] = [
      { ...genesis, action: 'publish' },
      { ...genesis, action: 'rollback', actor: 'publisher', documentId: doc.id, revision: 2 },
      { ...genesis, action: 'publish', actor: 'editor', documentId: doc.id, revision: 1 },
      { ...genesis, action: 'reject', actor: 'reviewer', documentId: doc.id, revision: 2 },
    ];
    for (const forged of cases) {
      const result = await fetch(root + '/restore', 'POST', { backup: { ...backup, audit: [forged] } });
      expect(result.status).toBe(422);
      expect(await result.json()).toMatchObject({ error: { code: 'invalid_backup' } });
    }
    expect(sqlite.prepare("SELECT count(*) n FROM demo_runs WHERE lab='content-desk'").get()?.n).toBe(1);
  });

  it('restores a full first-workspace audit and discloses any import trimming', async () => {
    const home = await create();
    const editor = await login(home, 'editor');
    const publisher = await login(home, 'publisher');
    const { id, documents: [doc] } = home.workspace;
    for (let version = 0; version < 80; version++) {
      const response = await command(id, editor, { type: version % 2 ? 'withdraw' : 'submit', documentId: doc.id, revision: 2 }, version);
      expect(response.status).toBe(200);
    }
    const backup = await (await fetch(contentDeskWorkspacePath(id) + '/backup', 'GET', undefined, publisher)).json() as ContentDeskBackup;
    expect(backup.audit).toHaveLength(81);
    const imported = await fetch(root + '/restore', 'POST', { backup });
    expect(imported.status).toBe(201);
    const restored = await imported.json() as ContentDeskCreated;
    expect(restored.workspace.audit).toHaveLength(82);
    expect(restored.workspace.audit[0]).toMatchObject({ source: 'imported', action: 'create_workspace' });
    expect(restored.workspace.audit.at(-1)).toMatchObject({ source: 'server', action: 'restore_workspace', note: null });
    const longBackup = { ...backup, audit: [...backup.audit, ...backup.audit.slice(1)] };
    const capped = await fetch(root + '/restore', 'POST', { backup: longBackup });
    expect(capped.status).toBe(201);
    const cappedWorkspace = await capped.json() as ContentDeskCreated;
    expect(cappedWorkspace.workspace.audit.at(-1)).toMatchObject({
      source: 'server', action: 'restore_workspace', note: expect.stringContaining('80 older imported events'),
    });
  }, 15_000);
});
