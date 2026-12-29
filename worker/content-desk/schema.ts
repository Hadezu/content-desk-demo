import {
  CONTENT_DESK_LIMITS as limits,
  type ContentDeskBlock,
  type ContentDeskCommand,
  type ContentDeskContent,
  type ContentDeskMutation,
  type ContentDeskTranslation,
} from '../../src/content-desk-contract';

export class DeskError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
  }
}

export function invalid(message: string, code = 'invalid_payload'): never {
  throw new DeskError(422, code, message);
}

export function missing() {
  return new DeskError(404, 'not_found', 'The requested workspace, page or asset was not found.');
}

export function revisionConflict() {
  return new DeskError(409, 'revision_conflict', 'The workspace or revision changed. Reload the latest saved version.');
}

export const encodedLength = (text: string) => new TextEncoder().encode(text).byteLength;
export const validId = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
export const validSlug = (value: unknown): value is string =>
  typeof value === 'string' && value.length <= limits.slugCharacters && /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) && value !== 'media';

export function record(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) invalid('Expected a JSON object.');
  return value as Record<string, unknown>;
}

export function exact(value: unknown, ...keys: string[]) {
  const item = record(value);
  if (Object.keys(item).length !== keys.length || keys.some(key => !Object.hasOwn(item, key))) {
    invalid('The JSON object contains missing or unsupported fields.');
  }
  return item;
}

export function text(value: unknown, max: number) {
  if (typeof value !== 'string' || value.length > max || !value.trim()) invalid('Enter text within the allowed length.');
  return value.trim();
}

export function integer(value: unknown, min: number, max: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) invalid('Invalid number.');
  return value;
}

export function list(value: unknown, max: number, min = 0): unknown[] {
  if (!Array.isArray(value) || value.length < min || value.length > max) invalid('Invalid list size.');
  return value;
}

export function id(value: unknown) {
  if (!validId(value)) invalid('Invalid reference identifier.');
  return value;
}

export function isoDate(value: unknown) {
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) {
    invalid('Invalid timestamp.');
  }
  return value;
}

export function safeFilename(value: unknown) {
  const filename = text(value, limits.filenameCharacters);
  if (!/^[\p{L}\p{N}][\p{L}\p{N}._ -]*\.png$/iu.test(filename)) invalid('Choose a PNG file with a valid filename.', 'invalid_media');
  return filename;
}

function safeLink(value: unknown) {
  const href = text(value, limits.linkUrlCharacters);
  if ([...href].some(char => char.charCodeAt(0) <= 32 || char.charCodeAt(0) === 127) || href.includes('\\')) {
    invalid('Only site-relative paths and HTTPS links may be used.', 'invalid_content');
  }
  if (href.startsWith('/') && !href.startsWith('//')) return href;
  const url = URL.canParse(href) ? new URL(href) : null;
  if (!url || url.protocol !== 'https:' || !href.startsWith('https://') || url.username || url.password) {
    invalid('Only site-relative paths and HTTPS links may be used.', 'invalid_content');
  }
  return href;
}

function block(value: unknown): ContentDeskBlock {
  const { type } = record(value);
  switch (type) {
    case 'heading':
    case 'paragraph':
      return { type, text: text(exact(value, 'type', 'text').text, type === 'heading' ? limits.headingCharacters : limits.paragraphCharacters) };
    case 'list':
      return { type, items: list(exact(value, 'type', 'items').items, limits.listItems, 1).map(item => text(item, limits.listItemCharacters)) };
    case 'link': {
      const { text: label, href } = exact(value, 'type', 'text', 'href');
      return { type, text: text(label, limits.linkTextCharacters), href: safeLink(href) };
    }
    case 'image': {
      const { mediaId, alt } = exact(value, 'type', 'mediaId', 'alt');
      return { type, mediaId: id(mediaId), alt: text(alt, limits.altCharacters) };
    }
    default:
      return invalid('Unsupported content block.', 'invalid_content');
  }
}

function translation(value: unknown): ContentDeskTranslation {
  const { title, summary, blocks } = exact(value, 'title', 'summary', 'blocks');
  return {
    title: text(title, limits.titleCharacters), summary: text(summary, limits.summaryCharacters),
    blocks: list(blocks, limits.blocksPerLocale, 1).map(block),
  };
}

export function content(value: unknown): ContentDeskContent {
  try {
    const data = exact(value, 'slug', 'parentId', 'order', 'translations');
    const { slug, order, parentId, translations } = data;
    if (!validSlug(slug)) invalid('Use lowercase letters, digits and hyphens for the page slug.');
    const { pl, en } = exact(translations, 'pl', 'en');
    const parsed: ContentDeskContent = {
      slug,
      parentId: parentId === null ? null : id(parentId),
      order: integer(order, 0, limits.navigationOrder),
      translations: { pl: translation(pl), en: translation(en) },
    };
    if (encodedLength(JSON.stringify(parsed)) > limits.documentBytes) invalid('This revision exceeds the content size limit.');
    return parsed;
  } catch (error) {
    if (!(error instanceof DeskError)) throw error;
    return invalid(error.message, 'invalid_content');
  }
}

function parseCommand(value: unknown): ContentDeskCommand {
  const { type } = record(value);
  switch (type) {
    case 'create_document':
      return { type, content: content(exact(value, 'type', 'content').content) };
    case 'edit': {
      const data = exact(value, 'type', 'documentId', 'revision', 'content');
      return { type, documentId: id(data.documentId), revision: integer(data.revision, 1, limits.revisionsPerDocument), content: content(data.content) };
    }
    case 'reject': {
      const data = exact(value, 'type', 'documentId', 'revision', 'note');
      return {
        type, documentId: id(data.documentId), revision: integer(data.revision, 1, limits.revisionsPerDocument),
        note: text(data.note, limits.reviewNoteCharacters),
      };
    }
    case 'submit':
    case 'withdraw':
    case 'approve':
    case 'publish':
    case 'rollback': {
      const data = exact(value, 'type', 'documentId', 'revision');
      return { type, documentId: id(data.documentId), revision: integer(data.revision, 1, limits.revisionsPerDocument) };
    }
    case 'upload_media': {
      const { filename, alt, data } = exact(value, 'type', 'filename', 'alt', 'data');
      return {
        type, filename: safeFilename(filename), alt: text(alt, limits.altCharacters),
        data: text(data, Math.ceil(limits.pngBytes / 3) * 4),
      };
    }
    default:
      return invalid('Unsupported workspace command.');
  }
}

export function mutation(value: unknown): ContentDeskMutation {
  const data = exact(value, 'operationId', 'expectedVersion', 'command');
  if (typeof data.operationId !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(data.operationId)) {
    invalid('Invalid operation identifier.');
  }
  return {
    operationId: data.operationId,
    expectedVersion: integer(data.expectedVersion, 0, limits.operations),
    command: parseCommand(data.command),
  };
}
