import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentDeskContent } from './content-desk-contract';
import {
  deskDraftKey, discardDeskDraft, discardWorkspaceDeskDrafts, hasDeskDraftInMemory, readDeskDraft, writeDeskDraft, type DeskDraftScope,
} from './content-desk-drafts';

const now = Date.parse('2026-12-30T00:00:00.000Z');
const scope: DeskDraftScope = {
  workspaceId: '00000000-0000-0000-0000-000000000001',
  documentId: '00000000-0000-0000-0000-000000000002',
  revision: 3,
  expiresAt: '2026-12-30T12:00:00.000Z',
};
const otherWorkspace = {...scope, workspaceId: '00000000-0000-0000-0000-000000000003'};
const otherDocument = {...scope, documentId: 'new', revision: 0};
const content: ContentDeskContent = {slug: 'intake', parentId: null, order: 0, translations: {
  pl: {title: 'Szkic roboczy', summary: '', blocks: [{type: 'list', items: ['Przykład', '']}]},
  en: {title: 'Working draft', summary: '', blocks: [{type: 'image', mediaId: '', alt: ''}]},
}};
const entries = new Map<string, string>();
const storage = {
  get length() { return entries.size; },
  key: (index: number) => [...entries.keys()][index] ?? null,
  getItem: (key: string) => entries.get(key) ?? null,
  setItem: (key: string, value: string) => entries.set(key, value),
  removeItem: (key: string) => entries.delete(key),
};

beforeEach(() => {
  entries.clear();
  vi.stubGlobal('sessionStorage', storage);
  vi.spyOn(Date, 'now').mockReturnValue(now);
});
afterEach(() => {
  discardWorkspaceDeskDrafts(scope.workspaceId);
  discardWorkspaceDeskDrafts(otherWorkspace.workspaceId);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('Content Desk tab draft', () => {
  it('keeps incomplete bilingual forms with the initial revision, workspace and document', () => {
    expect(writeDeskDraft(scope, content)).toBe('storage');
    expect(readDeskDraft(scope)).toMatchObject({kind: 'matching', draft: {revision: 3, content}});
    expect(readDeskDraft({...scope, revision: 4})).toMatchObject({kind: 'stale', draft: {revision: 3, content}});
    expect(readDeskDraft(otherWorkspace)).toEqual({kind: 'empty'});
    expect(readDeskDraft(otherDocument)).toEqual({kind: 'empty'});
    entries.set(deskDraftKey(otherWorkspace), entries.get(deskDraftKey(scope))!);
    expect(readDeskDraft(otherWorkspace)).toEqual({kind: 'invalid'});
  });

  it('rejects malformed, oversized, expired or tampered storage', () => {
    expect(writeDeskDraft(scope, content)).toBe('storage');
    const key = deskDraftKey(scope);
    const clean = JSON.parse(entries.get(key)!);
    for (const raw of ['{broken', ' '.repeat(100_001),
      JSON.stringify({...clean, savedAt: now + 1}),
      JSON.stringify({...clean, expiresAt: now}),
      JSON.stringify({...clean, credentials: {editor: 'synthetic fixture'}}),
      JSON.stringify({...clean, content: {...content, translations: {en: content.translations.en}}}),
    ]) {
      entries.set(key, raw);
      expect(readDeskDraft(scope)).toEqual({kind: 'invalid'});
    }
    entries.set(key, JSON.stringify(clean));
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(scope.expiresAt));
    expect(readDeskDraft(scope)).toEqual({kind: 'invalid'});
    expect(writeDeskDraft(scope, content)).toBe('rejected');
  });

  it('does not store extra form fields or credentials embedded in a link', () => {
    const withExtra = {...content, credentials: {editor: 'synthetic fixture'}};
    expect(writeDeskDraft(scope, withExtra)).toBe('rejected');
    const withCredentials = structuredClone(content);
    for (const href of ['//user:secret@example.invalid', 'https://demo:synthetic-secret', 'https://demo:1234',
      'https://demo:synthetic-secret@example.invalid', 'https://demo%3Asynthetic-secret', 'https:/demo:synthetic-secret']) {
      withCredentials.translations.en.blocks = [{type: 'link', text: 'Example', href}];
      expect(writeDeskDraft(scope, withCredentials)).toBe('rejected');
    }
    expect(readDeskDraft(scope)).toEqual({kind: 'empty'});
    expect(hasDeskDraftInMemory(scope.workspaceId)).toBe(false);
  });

  it('limits copies without evicting current work, and deletes only the selected scope', () => {
    expect(writeDeskDraft(otherDocument, content)).toBe('storage');
    expect(writeDeskDraft(otherWorkspace, content)).toBe('storage');
    const scopes = Array.from({length: 23}, (_, index) => ({
      ...scope, documentId: '00000000-0000-0000-0000-' + String(index + 10).padStart(12, '0'),
    }));
    for (const candidate of scopes.slice(0, -1)) expect(writeDeskDraft(candidate, content)).toBe('storage');
    expect(writeDeskDraft(scopes.at(-1)!, content)).toBe('memory');
    expect(readDeskDraft(otherDocument)).toMatchObject({kind: 'matching'});
    expect(discardDeskDraft(scopes[0])).toBe(true);
    expect(writeDeskDraft(scopes.at(-1)!, content)).toBe('storage');
    expect(discardWorkspaceDeskDrafts(scope.workspaceId)).toBe(true);
    expect(readDeskDraft(otherDocument)).toEqual({kind: 'empty'});
    expect(readDeskDraft(otherWorkspace)).toMatchObject({kind: 'matching'});
  });

  it('reports denied storage without throwing', () => {
    const denied = () => { throw new DOMException('Denied', 'SecurityError'); };
    vi.stubGlobal('sessionStorage', {getItem: denied, setItem: denied, removeItem: denied});
    expect(readDeskDraft(scope)).toEqual({kind: 'unavailable'});
    expect(writeDeskDraft(scope, content)).toBe('memory');
    expect(readDeskDraft(scope)).toMatchObject({kind: 'matching', location: 'memory', draft: {content}});
    expect(discardDeskDraft(scope)).toBe(false);
    expect(readDeskDraft(scope)).toEqual({kind: 'unavailable'});
  });

  it('prefers the latest read-only memory copy after a quota failure', () => {
    expect(writeDeskDraft(scope, content)).toBe('storage');
    vi.spyOn(storage, 'setItem').mockImplementation(() => { throw new DOMException('Quota reached', 'QuotaExceededError'); });
    const updated = {...content, slug: 'updated'};
    expect(writeDeskDraft(scope, updated)).toBe('memory');
    expect(readDeskDraft(scope)).toMatchObject({kind: 'matching', location: 'memory', draft: {content: updated}});
    expect(readDeskDraft({...scope, revision: 4})).toMatchObject({kind: 'stale', location: 'memory', draft: {content: updated}});
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse(scope.expiresAt));
    expect(readDeskDraft(scope)).toEqual({kind: 'invalid'});
  });
});
