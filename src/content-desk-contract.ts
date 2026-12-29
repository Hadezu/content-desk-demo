export const CONTENT_DESK_API = '/lab-api/content-desk';
export const CONTENT_DESK_PUBLIC = '/samples/content-desk/sites';
export const CONTENT_DESK_ROLES = ['editor', 'reviewer', 'publisher'] as const;
export const CONTENT_DESK_LOCALES = ['pl', 'en'] as const;
export const CONTENT_DESK_LIMITS = {
  documents: 6,
  revisionsPerDocument: 10,
  media: 6,
  pngBytes: 65_536,
  pngDimension: 1024,
  documentBytes: 4800,
  blocksPerLocale: 12,
  slugCharacters: 64,
  titleCharacters: 100,
  summaryCharacters: 260,
  headingCharacters: 100,
  paragraphCharacters: 600,
  listItems: 6,
  listItemCharacters: 180,
  linkTextCharacters: 130,
  linkUrlCharacters: 350,
  altCharacters: 160,
  filenameCharacters: 96,
  reviewNoteCharacters: 240,
  navigationOrder: 100,
  operations: 80,
  sessions: 24,
  audit: 161,
  workspaceBytes: 900_000,
  lifetimeSeconds: 86400,
} as const;

export type ContentDeskRole = (typeof CONTENT_DESK_ROLES)[number];
export type ContentDeskLocale = (typeof CONTENT_DESK_LOCALES)[number];
export type ContentDeskStatus = 'draft' | 'in_review' | 'approved' | 'published';
export type ContentDeskBlock =
  | { type: 'heading'; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'list'; items: string[] }
  | { type: 'link'; text: string; href: string }
  | { type: 'image'; mediaId: string; alt: string };

export interface ContentDeskTranslation {
  title: string;
  summary: string;
  blocks: ContentDeskBlock[];
}

export interface ContentDeskContent {
  slug: string;
  parentId: string | null;
  order: number;
  translations: Record<ContentDeskLocale, ContentDeskTranslation>;
}

export interface ContentDeskRevision {
  revision: number;
  createdAt: string;
  content: ContentDeskContent;
}

export interface ContentDeskDocument {
  id: string;
  status: ContentDeskStatus;
  currentRevision: number;
  publishedRevision: number | null;
  publishedRevisions: number[];
  reviewNote: string | null;
  revisions: ContentDeskRevision[];
}

export interface ContentDeskMedia {
  id: string;
  filename: string;
  alt: string;
  bytes: number;
  width: number;
  height: number;
}

export type ContentDeskCommand =
  | { type: 'create_document'; content: ContentDeskContent }
  | { type: 'edit'; documentId: string; revision: number; content: ContentDeskContent }
  | { type: 'submit' | 'withdraw' | 'approve' | 'publish' | 'rollback'; documentId: string; revision: number }
  | { type: 'reject'; documentId: string; revision: number; note: string }
  | { type: 'upload_media'; filename: string; alt: string; data: string };

export interface ContentDeskMutation {
  operationId: string;
  expectedVersion: number;
  command: ContentDeskCommand;
}

export interface ContentDeskAudit {
  source: 'server' | 'imported';
  action: ContentDeskCommand['type'] | 'create_workspace' | 'restore_workspace';
  actor: ContentDeskRole | 'system';
  at: string;
  documentId: string | null;
  revision: number | null;
  note: string | null;
}

export interface ContentDeskWorkspace {
  id: string;
  createdAt: string;
  expiresAt: string;
  version: number;
  documents: ContentDeskDocument[];
  media: ContentDeskMedia[];
  audit: ContentDeskAudit[];
}

export interface ContentDeskSession {
  workspace: ContentDeskWorkspace;
  role: ContentDeskRole;
}

export interface ContentDeskCreated {
  workspace: ContentDeskWorkspace;
  credentials: Record<ContentDeskRole, string>;
}

export interface ContentDeskCommandResult extends ContentDeskSession {
  replayed: boolean;
  operationVersion: number;
}

export interface ContentDeskBackup {
  schemaVersion: 1;
  documents: ContentDeskDocument[];
  media: Array<ContentDeskMedia & { data: string }>;
  audit: ContentDeskAudit[];
}

export interface ContentDeskError {
  error: { code: string; message: string };
}

export const contentDeskWorkspacePath = (id: string) => CONTENT_DESK_API + '/workspaces/' + id;
export const contentDeskPreviewPath = (id: string, documentId: string, revision: number, locale: ContentDeskLocale) =>
  contentDeskWorkspacePath(id) + '/preview/' + documentId + '/' + revision + '/' + locale;
export const contentDeskMediaPath = (id: string, mediaId: string) => contentDeskWorkspacePath(id) + '/media/' + mediaId;
export const contentDeskPublicPath = (id: string, locale: ContentDeskLocale, slug: string) =>
  CONTENT_DESK_PUBLIC + '/' + id + '/' + locale + '/' + slug;
export const contentDeskPublicMediaPath = (id: string, mediaId: string) =>
  CONTENT_DESK_PUBLIC + '/' + id + '/media/' + mediaId;
