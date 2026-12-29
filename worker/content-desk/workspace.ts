import {
  CONTENT_DESK_LIMITS as limits,
  CONTENT_DESK_LOCALES,
  type ContentDeskAudit,
  type ContentDeskBackup,
  type ContentDeskCommand,
  type ContentDeskContent,
  type ContentDeskDocument,
  type ContentDeskMedia,
  type ContentDeskMutation,
  type ContentDeskRole,
  type ContentDeskStatus,
  type ContentDeskWorkspace,
} from '../../src/content-desk-contract';
import { inspectPng } from './png';
import { DeskError, invalid, missing, revisionConflict } from './schema';

export type StoredMedia = ContentDeskMedia & { data: string };
export interface Receipt {
  actor: ContentDeskRole;
  operationId: string;
  fingerprint: string;
  version: number;
}

export interface StoredWorkspace extends Omit<ContentDeskWorkspace, 'media'> {
  media: StoredMedia[];
  keyHashes: Record<ContentDeskRole, string>;
  receipts: Receipt[];
}

const png = 'iVBORw0KGgoAAAANSUhEUgAAAPAAAABsCAIAAADbk6j9AAABk0lEQVR4nO3asWlDURBFQRWhNpypBzfpXtyFc/egApwJgxJhvtn3zh+YdGGDE97L9fYGq3n//Pjt9cPL+OvwTNCkCJoUQZMiaFIETYqgSRE0KYImRdCkCJoUQZMiaFIETYqgSRE0KYImZT7or/s3PAiaFEGTImhSBE2KoEkRNCnbBw0HEjQpgiZF0KQImhRBkyJoUgRNiqBJETQpgiZF0KQImpT5oMfnXac1Hp+gEbSgEbSgz2A8PkEjaEEjaEGfwXh8zaDhQIImRdCkCJoUQZMiaFIETYqgSRE0KYImRdCkCJoUQZMyH/T46Ix/ImhSBE2KoEkRNCmCJkXQpJw0aDiQoEkRNCmCJkXQpAiaFEGTImhSBE2KoEkRNCmCJkXQpMwHPT4KW9B4FvsS9IrGs9iXoFc0nsW+BL2i8Sz2JegVjWexL0GvaDyLfQl6ReNZ7Gs+aDiQoEkRNCmCJkXQpAiaFEGTImhSBE2KoEkRNCmCJkXQpAiaFEGTImhSBE2KoEkRNCmCJkXQpAiaFEGT8uegfwADxSULeLnr9wAAAABJRU5ErkJggg==';

function seedContent(mediaId: string): ContentDeskContent {
  return {
    slug: 'safe-csv-import', parentId: null, order: 0,
    translations: {
      en: {
        title: 'Safe CSV imports',
        summary: 'A practical instruction for checking a synthetic CSV before import.',
        blocks: [
          { type: 'heading', text: 'Protect the source' },
          { type: 'paragraph', text: 'Keep leading zeros in identifiers. Work on a copy and retain the original file.' },
          { type: 'list', items: ['Flag duplicate identifiers.', 'Set aside rows that fail validation.', 'Compare agreed counts and totals.'] },
          { type: 'image', mediaId, alt: 'Four steps in the sample import checklist' },
        ],
      },
      pl: {
        title: 'Bezpieczny import CSV',
        summary: 'Praktyczna instrukcja sprawdzania syntetycznego pliku CSV przed importem.',
        blocks: [
          { type: 'heading', text: 'Chroń dane źródłowe' },
          { type: 'paragraph', text: 'Zachowaj zera na początku identyfikatorów. Pracuj na kopii i zachowaj oryginał.' },
          { type: 'list', items: ['Oznacz duplikaty identyfikatorów.', 'Oddziel wiersze z błędami.', 'Porównaj uzgodnione liczby rekordów i sumy.'] },
          { type: 'image', mediaId, alt: 'Cztery kroki przykładowej kontroli importu' },
        ],
      },
    },
  };
}

export function newWorkspace(id: string, keyHashes: StoredWorkspace['keyHashes'], seconds: number, backup?: ContentDeskBackup): StoredWorkspace {
  const at = new Date(seconds * 1000).toISOString();
  const workspace: StoredWorkspace = {
    id, keyHashes, createdAt: at,
    expiresAt: new Date((seconds + limits.lifetimeSeconds) * 1000).toISOString(),
    version: 0, documents: [], media: [], audit: [], receipts: [],
  };
  let omittedAudit = 0;
  if (backup) {
    workspace.documents = backup.documents.map(document => ({
      ...document,
      // Imported approvals cannot authorise a new publication in the restored workspace.
      status: document.status === 'published' ? 'published' : 'draft',
    }));
    workspace.media = backup.media;
    // Keep an entire first workspace's audit, while reserving room for subsequent writes.
    const importLimit = limits.audit - limits.operations;
    omittedAudit = Math.max(0, backup.audit.length - importLimit);
    workspace.audit = backup.audit.slice(-importLimit).map(event => ({ ...event, source: 'imported' }));
  } else {
    const mediaId = crypto.randomUUID();
    workspace.media = [{ id: mediaId, filename: 'import-checklist.png', alt: 'Synthetic import checklist', data: png, bytes: atob(png).length, width: 240, height: 108 }];
    const published = seedContent(mediaId);
    const draft = structuredClone(published);
    draft.translations.en.summary = 'Draft: add the second-person verification step before import.';
    draft.translations.pl.summary = 'Wersja robocza: dodaj weryfikację przez drugą osobę przed importem.';
    workspace.documents = [{
      id: crypto.randomUUID(), status: 'draft', currentRevision: 2, publishedRevision: 1,
      publishedRevisions: [1], reviewNote: null,
      revisions: [{ revision: 1, createdAt: at, content: published }, { revision: 2, createdAt: at, content: draft }],
    }];
  }
  workspace.audit.push({
    source: 'server', at, actor: 'system', action: backup ? 'restore_workspace' : 'create_workspace',
    documentId: null, revision: null,
    note: omittedAudit ? `${omittedAudit} older imported events omitted to keep the restored audit within its limit.` : null,
  });
  return workspace;
}

export function visibleWorkspace(state: StoredWorkspace): ContentDeskWorkspace {
  const { id, createdAt, expiresAt, version, documents, audit } = state;
  return {
    id, createdAt, expiresAt, version, documents, audit,
    media: state.media.map(({ id, filename, alt, width, height, bytes }) => ({ id, filename, alt, width, height, bytes })),
  };
}

export function backupWorkspace({ documents, media, audit }: StoredWorkspace): ContentDeskBackup {
  return { schemaVersion: 1, documents, media, audit };
}

export function blocksReference(content: ContentDeskContent, mediaId: string) {
  return CONTENT_DESK_LOCALES.some(locale =>
    content.translations[locale].blocks.some(block => block.type === 'image' && block.mediaId === mediaId));
}

export function selectedRevision(document: ContentDeskDocument, revision: number | null) {
  return revision === null ? undefined : document.revisions.find(item => item.revision === revision);
}

function validProjection(pages: Iterable<[string, ContentDeskContent]>) {
  const graph = new Map(pages);
  if (new Set([...graph.values()].map(item => item.slug)).size !== graph.size) {
    invalid('Page slugs must be unique within the workspace.', 'duplicate_slug');
  }
  for (const [id, page] of graph) {
    const visited = new Set([id]);
    let parent = page.parentId;
    while (parent !== null) {
      const next = graph.get(parent);
      if (!next || visited.has(parent)) invalid('Page hierarchy contains a missing parent or a cycle.', 'invalid_content');
      visited.add(parent);
      parent = next.parentId;
    }
  }
}

export function validateGraph(documents: ContentDeskDocument[], media: ContentDeskMedia[]) {
  const ids = new Set(documents.map(doc => doc.id));
  const mediaIds = new Set(media.map(item => item.id));
  if (ids.size !== documents.length || mediaIds.size !== media.length) invalid('Duplicate document or asset IDs.');
  const heads = new Map<string, ContentDeskContent>();
  const published = new Map<string, ContentDeskContent>();
  for (const doc of documents) {
    for (const { content } of doc.revisions) {
      if (content.parentId !== null && (!ids.has(content.parentId) || content.parentId === doc.id)) {
        invalid('Page hierarchy contains an invalid parent.', 'invalid_content');
      }
      for (const locale of CONTENT_DESK_LOCALES) {
        if (content.translations[locale].blocks.some(block => block.type === 'image' && !mediaIds.has(block.mediaId))) {
          invalid('This revision references an unknown asset.', 'invalid_content');
        }
      }
    }
    heads.set(doc.id, selectedRevision(doc, doc.currentRevision)!.content);
    const live = selectedRevision(doc, doc.publishedRevision);
    if (live) published.set(doc.id, live.content);
  }
  validProjection(heads);
  validProjection(published);
}

function limit(message: string): never {
  return invalid(message, 'limit_reached');
}

function transition(document: ContentDeskDocument, from: ContentDeskStatus[], status: ContentDeskStatus) {
  if (!from.includes(document.status)) throw new DeskError(409, 'invalid_transition', 'This action is unavailable in the current workflow state.');
  document.status = status;
  document.reviewNote = null;
}

export const commandRole: Record<ContentDeskCommand['type'], ContentDeskRole> = {
  create_document: 'editor', edit: 'editor', submit: 'editor', withdraw: 'editor', reject: 'reviewer', approve: 'reviewer',
  publish: 'publisher', rollback: 'publisher', upload_media: 'editor',
};

function revise(document: ContentDeskDocument, command: Exclude<ContentDeskCommand, { type: 'create_document' | 'upload_media' }>, at: string) {
  if (command.type === 'rollback') {
    if (!document.publishedRevisions.includes(command.revision) || document.publishedRevision === command.revision) {
      throw new DeskError(409, 'invalid_transition', 'Choose a different previously published revision.');
    }
    document.publishedRevision = command.revision;
    return;
  }
  if (document.currentRevision !== command.revision) throw revisionConflict();
  switch (command.type) {
    case 'edit':
      if (document.revisions.length >= limits.revisionsPerDocument) limit('This page has reached the revision limit.');
      document.currentRevision += 1;
      document.revisions.push({ revision: document.currentRevision, createdAt: at, content: command.content });
      document.status = 'draft';
      document.reviewNote = null;
      break;
    case 'submit':
      transition(document, ['draft'], 'in_review');
      break;
    case 'withdraw':
      transition(document, ['in_review', 'approved'], 'draft');
      break;
    case 'approve':
      transition(document, ['in_review'], 'approved');
      break;
    case 'reject':
      transition(document, ['in_review'], 'draft');
      document.reviewNote = command.note;
      break;
    case 'publish':
      transition(document, ['approved'], 'published');
      document.publishedRevision = document.currentRevision;
      document.publishedRevisions.push(document.currentRevision);
  }
}

export function findReceipt(state: StoredWorkspace, actor: ContentDeskRole, operationId: string, fingerprint: string) {
  const receipt = state.receipts.find(item => item.actor === actor && item.operationId === operationId);
  if (receipt && receipt.fingerprint !== fingerprint) {
    throw new DeskError(409, 'operation_conflict', 'This operation identifier was already used with a different payload.');
  }
  return receipt;
}

export async function execute(state: StoredWorkspace, actor: ContentDeskRole, mutation: ContentDeskMutation, fingerprint: string, at: string) {
  const { command, operationId, expectedVersion } = mutation;
  if (commandRole[command.type] !== actor) throw new DeskError(403, 'role_forbidden', 'This role cannot perform the requested action.');
  if (state.version !== expectedVersion) throw revisionConflict();
  if (state.receipts.length >= limits.operations) limit('This workspace has reached the write limit.');
  if (state.audit.length >= limits.audit) limit('This restored workspace has reached the audit history limit.');
  const next = structuredClone(state);
  let documentId: string | null = null;
  let revision: number | null = null;
  if (command.type === 'create_document') {
    if (next.documents.length >= limits.documents) limit('This workspace has reached the page limit.');
    documentId = crypto.randomUUID();
    revision = 1;
    next.documents.push({
      id: documentId, status: 'draft', currentRevision: 1, publishedRevision: null, publishedRevisions: [], reviewNote: null,
      revisions: [{ revision, createdAt: at, content: command.content }],
    });
  } else if (command.type === 'upload_media') {
    if (next.media.length >= limits.media) limit('This workspace has reached the image limit.');
    const dimensions = await inspectPng(command.data);
    next.media.push({ id: crypto.randomUUID(), filename: command.filename, alt: command.alt, data: command.data, ...dimensions });
  } else {
    const document = next.documents.find(item => item.id === command.documentId);
    if (!document) throw missing();
    revise(document, command, at);
    documentId = document.id;
    revision = command.type === 'rollback' ? command.revision : document.currentRevision;
  }
  validateGraph(next.documents, next.media);
  next.version += 1;
  next.audit.push({
    source: 'server', at, actor, action: command.type, documentId, revision,
    note: command.type === 'reject' ? command.note : null,
  });
  next.receipts.push({ actor, operationId, fingerprint, version: next.version });
  return next;
}
