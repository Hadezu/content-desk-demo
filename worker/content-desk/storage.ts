import {
  CONTENT_DESK_LIMITS as limits,
  CONTENT_DESK_ROLES,
  type ContentDeskBackup,
  type ContentDeskRole,
} from '../../src/content-desk-contract';
import { DeskError, encodedLength, validId } from './schema';
import { newWorkspace, visibleWorkspace, type StoredWorkspace } from './workspace';

const workspaceLab = 'content-desk';
const sessionLab = 'content-desk-session';
const workspaceRecord = 'workspace';
const nowSeconds = () => Math.floor(Date.now() / 1000);
const cutoff = () => nowSeconds() - limits.lifetimeSeconds;
const hex = (bytes: Uint8Array) => Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('');
const secret = () => hex(crypto.getRandomValues(new Uint8Array(32)));
export const isSecret = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
export const hash = async (value: string) => hex(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))));

interface WorkspaceRow {
  state: StoredWorkspace;
  report: string;
  createdAt: number;
}

function encode(state: StoredWorkspace) {
  const report = JSON.stringify(state);
  if (encodedLength(report) > limits.workspaceBytes) {
    throw new DeskError(422, 'limit_reached', 'The workspace exceeds its storage size limit.');
  }
  return report;
}

export class DeskRepository {
  constructor(private readonly db: D1Database) {}

  async workspace(id: string): Promise<WorkspaceRow | null> {
    const row = await this.db.prepare('SELECT report,created_at FROM demo_runs WHERE session_id=? AND run_id=? AND lab=? AND created_at>?')
      .bind(id, workspaceRecord, workspaceLab, cutoff()).first<{ report: string; created_at: number }>();
    return row ? { state: JSON.parse(row.report) as StoredWorkspace, report: row.report, createdAt: row.created_at } : null;
  }

  async create(backup?: ContentDeskBackup) {
    const credentials = { editor: secret(), reviewer: secret(), publisher: secret() };
    const [editor, reviewer, publisher] = await Promise.all(CONTENT_DESK_ROLES.map(role => hash(credentials[role])));
    const at = nowSeconds();
    const workspace = newWorkspace(crypto.randomUUID(), { editor, reviewer, publisher }, at, backup);
    const result = await this.db.prepare('INSERT INTO demo_runs (session_id,run_id,lab,report,created_at) VALUES (?,?,?,?,?)')
      .bind(workspace.id, workspaceRecord, workspaceLab, encode(workspace), at).run();
    if (result.meta.changes !== 1) throw new Error('Workspace was not inserted');
    return { workspace: visibleWorkspace(workspace), credentials };
  }

  async replace(previous: WorkspaceRow, next: StoredWorkspace) {
    const saved = await this.db.prepare('UPDATE demo_runs SET report=? WHERE session_id=? AND run_id=? AND lab=? AND created_at>? AND report=?')
      .bind(encode(next), previous.state.id, workspaceRecord, workspaceLab, cutoff(), previous.report).run();
    return saved.meta.changes === 1;
  }

  async issueSession(workspace: WorkspaceRow, role: ContentDeskRole, cookie: string | null) {
    const token = secret();
    const digest = await hash(token);
    const { id } = workspace.state;
    const active = await this.sessionKey(cookie);
    const minimumCreatedAt = cutoff();
    const report = JSON.stringify({ role });
    if (active?.workspaceId === id) {
      const rotated = await this.db.prepare(
        'UPDATE demo_runs SET run_id=?,report=? WHERE session_id=? AND run_id=? AND lab=? AND created_at>?' +
        ' AND EXISTS (SELECT 1 FROM demo_runs WHERE session_id=? AND run_id=? AND lab=? AND created_at>?)',
      ).bind(digest, report, id, active.digest, sessionLab, minimumCreatedAt,
        id, workspaceRecord, workspaceLab, minimumCreatedAt).run();
      if (rotated.meta.changes !== 1) {
        throw new DeskError(409, 'session_changed', 'This browser session changed. Sign out and try the access key again.');
      }
      return id + '.' + token;
    }

    const allowed = await this.db.prepare(
      'INSERT INTO demo_runs (session_id,run_id,lab,report,created_at) SELECT ?,?,?,?,?' +
      ' WHERE EXISTS (SELECT 1 FROM demo_runs WHERE session_id=? AND run_id=? AND lab=? AND created_at>?)' +
      ' AND (SELECT count(*) FROM demo_runs WHERE session_id=? AND lab=? AND created_at>?) < ?',
    ).bind(id, digest, sessionLab, report, workspace.createdAt,
      id, workspaceRecord, workspaceLab, minimumCreatedAt, id, sessionLab, minimumCreatedAt, limits.sessions).run();
    if (allowed.meta.changes !== 1) throw new DeskError(422, 'limit_reached', 'This workspace cannot open another session.');
    return id + '.' + token;
  }

  private async sessionKey(cookie: string | null) {
    if (!cookie) return null;
    const [workspaceId, token, extra] = cookie.split('.');
    if (!validId(workspaceId) || !isSecret(token) || extra !== undefined) return null;
    return { workspaceId, digest: await hash(token) };
  }

  async session(cookie: string | null) {
    const key = await this.sessionKey(cookie);
    if (!key) return null;
    const row = await this.db.prepare('SELECT report FROM demo_runs WHERE session_id=? AND run_id=? AND lab=? AND created_at>?')
      .bind(key.workspaceId, key.digest, sessionLab, cutoff()).first<{ report: string }>();
    if (!row) return null;
    const { role } = JSON.parse(row.report) as { role: ContentDeskRole };
    return CONTENT_DESK_ROLES.includes(role) ? { workspaceId: key.workspaceId, role } : null;
  }

  async endSession(cookie: string | null) {
    const key = await this.sessionKey(cookie);
    if (key) await this.db.prepare('DELETE FROM demo_runs WHERE session_id=? AND run_id=? AND lab=?')
      .bind(key.workspaceId, key.digest, sessionLab).run();
  }
}
