import {
  CONTENT_DESK_LIMITS as limits, type ContentDeskBlock, type ContentDeskContent, type ContentDeskTranslation,
} from './content-desk-contract';

const prefix = 'content-desk:draft:v1:';
const maxDrafts = 24;
const maxCharacters = 100_000;
const maxAge = limits.lifetimeSeconds * 1_000;
const memory = new Map<string, string>();

export type DeskDraftScope = {workspaceId: string; documentId: string; revision: number; expiresAt: string};
type Draft = Pick<DeskDraftScope, 'workspaceId' | 'documentId' | 'revision'> & {
  savedAt: number; expiresAt: number; content: ContentDeskContent;
};
export type DeskDraftRead =
  | {kind: 'matching' | 'stale'; draft: Draft; location: 'storage' | 'memory'}
  | {kind: 'empty' | 'invalid' | 'unavailable'};
export type DeskDraftWrite = 'storage' | 'memory' | 'rejected';

export const deskDraftKey = ({workspaceId, documentId}: Pick<DeskDraftScope, 'workspaceId' | 'documentId'>) =>
  prefix + workspaceId + '/' + documentId;

export const deskDraftExpiry = (draft: Draft) => Math.min(draft.expiresAt, draft.savedAt + maxAge);

function object(value: unknown, ...keys: string[]): Record<string, unknown> | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return;
  if (Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) return;
  return value as Record<string, unknown>;
}

const text = (value: unknown, max: number): value is string => typeof value === 'string' && value.length <= max;
const identifier = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const array = (value: unknown, max: number): value is unknown[] =>
  Array.isArray(value) && value.length > 0 && value.length <= max;

function draftLink(value: string) {
  const href = value.trim();
  const scheme = 'https://';
  if (scheme.startsWith(href) || /^\/(?![/\\])/.test(href)) return true;
  if (!href.startsWith(scheme)) return false;
  // A colon may introduce a password while the editor is still typing the authority.
  const authority = href.slice(scheme.length).split(/[/?#]/, 1)[0];
  return Boolean(authority) && !/[:@%\\\s]/.test(authority);
}

function block(value: unknown): value is ContentDeskBlock {
  const name = value !== null && typeof value === 'object' ? (value as {type?: unknown}).type : undefined;
  switch (name) {
    case 'heading':
    case 'paragraph':
      return text(object(value, 'type', 'text')?.text, name === 'heading' ? limits.headingCharacters : limits.paragraphCharacters);
    case 'list': {
      const items = object(value, 'type', 'items')?.items;
      return array(items, limits.listItems) && items.every(item => text(item, limits.listItemCharacters));
    }
    case 'link': {
      const link = object(value, 'type', 'text', 'href');
      return Boolean(link && text(link.text, limits.linkTextCharacters) && text(link.href, limits.linkUrlCharacters)
        && draftLink(link.href));
    }
    case 'image': {
      const image = object(value, 'type', 'alt', 'mediaId');
      return Boolean(image && text(image.alt, limits.altCharacters) && (image.mediaId === '' || identifier(image.mediaId)));
    }
    default:
      return false;
  }
}

function translation(value: unknown): value is ContentDeskTranslation {
  const data = object(value, 'title', 'summary', 'blocks');
  return Boolean(data && text(data.title, limits.titleCharacters) && text(data.summary, limits.summaryCharacters)
    && array(data.blocks, limits.blocksPerLocale) && data.blocks.every(block));
}

function form(value: unknown): value is ContentDeskContent {
  const data = object(value, 'slug', 'parentId', 'order', 'translations');
  const translations = object(data?.translations, 'pl', 'en');
  // Empty fields and other incomplete form values can still be useful for recovery.
  return Boolean(data && translations && text(data.slug, limits.slugCharacters)
    && (data.parentId === null || identifier(data.parentId))
    && typeof data.order === 'number' && Number.isFinite(data.order)
    && translation(translations.pl) && translation(translations.en));
}

function decode(raw: string, now: number): Draft | undefined {
  if (raw.length > maxCharacters) return;
  let value: unknown;
  try { value = JSON.parse(raw); }
  catch { return; }
  const data = object(value, 'workspaceId', 'documentId', 'revision', 'savedAt', 'expiresAt', 'content');
  if (data && identifier(data.workspaceId) && (data.documentId === 'new' || identifier(data.documentId))
    && typeof data.revision === 'number' && Number.isSafeInteger(data.revision) && data.revision >= 0
    && typeof data.savedAt === 'number' && Number.isSafeInteger(data.savedAt) && data.savedAt <= now
    && now - data.savedAt < maxAge && typeof data.expiresAt === 'number' && Number.isSafeInteger(data.expiresAt)
    && data.expiresAt > now && form(data.content)) {
    return {workspaceId: data.workspaceId, documentId: data.documentId, revision: data.revision,
      savedAt: data.savedAt, expiresAt: data.expiresAt, content: data.content};
  }
}

function readCopy(scope: DeskDraftScope, raw: string, location: 'storage' | 'memory'): DeskDraftRead {
  const draft = decode(raw, Date.now());
  if (!draft || draft.workspaceId !== scope.workspaceId || draft.documentId !== scope.documentId
    || draft.expiresAt !== Date.parse(scope.expiresAt)) return {kind: 'invalid'};
  return {kind: draft.revision === scope.revision ? 'matching' : 'stale', draft, location};
}

export function readDeskDraft(scope: DeskDraftScope): DeskDraftRead {
  const key = deskDraftKey(scope);
  const temporary = memory.get(key);
  if (temporary !== undefined) return readCopy(scope, temporary, 'memory');
  try {
    const raw = sessionStorage.getItem(key);
    return raw === null ? {kind: 'empty'} : readCopy(scope, raw, 'storage');
  } catch { return {kind: 'unavailable'}; }
}

function storedKeys(storage: Storage) {
  const keys: string[] = [];
  for (let index = 0; index < storage.length; index += 1) {
    const key = storage.key(index);
    if (key?.startsWith(prefix)) keys.push(key);
  }
  return keys;
}

function remember(key: string, raw: string, now: number): DeskDraftWrite {
  for (const [candidate, previous] of memory) {
    if (!decode(previous, now)) memory.delete(candidate);
  }
  if (memory.size >= maxDrafts && !memory.has(key)) return 'rejected';
  memory.set(key, raw);
  return 'memory';
}

export function hasDeskDraftInMemory(workspaceId: string) {
  const now = Date.now();
  return [...memory].some(([key, raw]) => key.startsWith(prefix + workspaceId + '/') && Boolean(decode(raw, now)));
}

export function writeDeskDraft(scope: DeskDraftScope, content: ContentDeskContent): DeskDraftWrite {
  const savedAt = Date.now();
  const expiresAt = Date.parse(scope.expiresAt);
  if (!form(content) || !Number.isFinite(expiresAt) || expiresAt <= savedAt) return 'rejected';
  const {workspaceId, documentId, revision} = scope;
  const raw = JSON.stringify({workspaceId, documentId, revision, savedAt, expiresAt, content});
  if (raw.length > maxCharacters) return 'rejected';
  const key = deskDraftKey(scope);
  try {
    const storage = sessionStorage;
    if (storage.getItem(key) === null) {
      for (const candidate of storedKeys(storage)) {
        const previous = storage.getItem(candidate);
        if (previous !== null && !decode(previous, savedAt)) storage.removeItem(candidate);
      }
      if (storedKeys(storage).length >= maxDrafts) return remember(key, raw, savedAt);
    }
    storage.setItem(key, raw);
    memory.delete(key);
    return 'storage';
  } catch { return remember(key, raw, savedAt); }
}

export function discardDeskDraft(scope: DeskDraftScope) {
  const key = deskDraftKey(scope);
  memory.delete(key);
  try {
    sessionStorage.removeItem(key);
    return true;
  } catch { return false; }
}

export function discardWorkspaceDeskDrafts(workspaceId: string) {
  const workspacePrefix = prefix + workspaceId + '/';
  for (const key of memory.keys()) {
    if (key.startsWith(workspacePrefix)) memory.delete(key);
  }
  try {
    for (const key of storedKeys(sessionStorage)) {
      if (key.startsWith(workspacePrefix)) sessionStorage.removeItem(key);
    }
    return true;
  } catch { return false; }
}
