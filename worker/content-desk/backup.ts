import {
  CONTENT_DESK_LIMITS as limits,
  type ContentDeskAudit,
  type ContentDeskBackup,
  type ContentDeskDocument,
  type ContentDeskStatus,
} from '../../src/content-desk-contract';
import { inspectPng } from './png';
import { content, DeskError, exact, id, integer, invalid, isoDate, list, safeFilename, text } from './schema';
import { commandRole, selectedRevision, validateGraph } from './workspace';

const statuses = new Set(['draft', 'in_review', 'approved', 'published']);
const auditActors: Record<ContentDeskAudit['action'], ContentDeskAudit['actor']> = {
  ...commandRole, create_workspace: 'system', restore_workspace: 'system',
};

function document(value: unknown): ContentDeskDocument {
  const data = exact(value, 'id', 'status', 'currentRevision', 'publishedRevision', 'publishedRevisions', 'reviewNote', 'revisions');
  const revisions = list(data.revisions, limits.revisionsPerDocument, 1).map((value, index) => {
    const revision = exact(value, 'revision', 'createdAt', 'content');
    if (revision.revision !== index + 1) invalid('Revision history is out of order or incomplete.');
    return { revision: index + 1, createdAt: isoDate(revision.createdAt), content: content(revision.content) };
  });
  if (typeof data.status !== 'string' || !statuses.has(data.status) || data.currentRevision !== revisions.length) {
    invalid('Invalid document workflow status or current revision.');
  }
  const status = data.status as ContentDeskStatus;
  const currentRevision = revisions.length;
  const publishedRevisions = list(data.publishedRevisions, limits.revisionsPerDocument).map(value => integer(value, 1, currentRevision));
  const publishedRevision = data.publishedRevision === null ? null : integer(data.publishedRevision, 1, currentRevision);
  if (publishedRevisions.some((value, index) => index > 0 && value <= publishedRevisions[index - 1]) ||
      (publishedRevision === null && publishedRevisions.length) ||
      (publishedRevision !== null && !publishedRevisions.includes(publishedRevision)) ||
      ((status === 'published') !== publishedRevisions.includes(currentRevision))) {
    invalid('Published pointers or history are inconsistent.');
  }
  const reviewNote = data.reviewNote === null ? null : text(data.reviewNote, limits.reviewNoteCharacters);
  if (reviewNote !== null && status !== 'draft') invalid('The review note is inconsistent with the current workflow status.');
  return { id: id(data.id), status, currentRevision, publishedRevision, publishedRevisions, reviewNote, revisions };
}

function audit(value: unknown, documents: ContentDeskDocument[]): ContentDeskAudit {
  const { source, action, actor, at, documentId, revision, note } = exact(value, 'source', 'action', 'actor', 'at', 'documentId', 'revision', 'note');
  if ((source !== 'server' && source !== 'imported') || typeof action !== 'string' || !Object.hasOwn(auditActors, action)) {
    invalid('Invalid audit event.');
  }
  const kind = action as ContentDeskAudit['action'];
  const expectedActor = auditActors[kind];
  if (actor !== expectedActor) invalid('Audit actor cannot perform the recorded action.');
  const requiresDocument = kind !== 'create_workspace' && kind !== 'restore_workspace' && kind !== 'upload_media';
  let auditDocument: string | null = null;
  let auditRevision: number | null = null;
  if (requiresDocument) {
    auditDocument = id(documentId);
    auditRevision = integer(revision, 1, limits.revisionsPerDocument);
    const doc = documents.find(item => item.id === auditDocument);
    if (!doc || !selectedRevision(doc, auditRevision)) invalid('Audit event references a missing revision.');
    if ((kind === 'publish' || kind === 'rollback') && !doc.publishedRevisions.includes(auditRevision)) {
      invalid('Publication audit event references a revision without a publication.');
    }
    if ((kind === 'create_document' && auditRevision !== 1) || (kind === 'edit' && auditRevision === 1)) {
      invalid('Audit revision is inconsistent with the recorded action.');
    }
  } else if (documentId !== null || revision !== null) {
    invalid('This audit action does not reference a document revision.');
  }
  if (note !== null && kind !== 'reject' && kind !== 'restore_workspace') invalid('This audit action does not contain a note.');
  return {
    source: 'imported', action: kind, actor: expectedActor,
    at: isoDate(at), documentId: auditDocument, revision: auditRevision,
    note: note === null && kind !== 'reject' ? null : text(note, limits.reviewNoteCharacters),
  };
}

export async function parseBackup(value: unknown): Promise<ContentDeskBackup> {
  try {
    const data = exact(value, 'schemaVersion', 'documents', 'media', 'audit');
    if (data.schemaVersion !== 1) invalid('Unsupported backup format version.');
    const documents = list(data.documents, limits.documents, 1).map(document);
    const media: ContentDeskBackup['media'] = [];
    for (const raw of list(data.media, limits.media)) {
      const item = exact(raw, 'id', 'filename', 'alt', 'bytes', 'width', 'height', 'data');
      const data = text(item.data, Math.ceil(limits.pngBytes / 3) * 4);
      const inspected = await inspectPng(data);
      if (item.bytes !== inspected.bytes || item.width !== inspected.width || item.height !== inspected.height) {
        invalid('Saved image metadata does not match the PNG bytes.');
      }
      media.push({ id: id(item.id), filename: safeFilename(item.filename), alt: text(item.alt, limits.altCharacters), data, ...inspected });
    }
    validateGraph(documents, media);
    return { schemaVersion: 1, documents, media, audit: list(data.audit, limits.audit).map(value => audit(value, documents)) };
  } catch (error) {
    if (!(error instanceof DeskError)) throw error;
    return invalid(error.message, 'invalid_backup');
  }
}
