import type { ExternalUrlIntentSource, ExternalUrlIntentDecision } from './external-url-intent';

export const LOCAL_DOCUMENT_SCHEME = 'shelf-document';
export const HTML_DOCUMENT_EXTENSIONS = ['.html', '.htm'];
export const MARKDOWN_DOCUMENT_EXTENSIONS = ['.md', '.markdown'];
export const FILE_LINE_SUFFIX = /(?:#L?(\d+)(?:C\d+)?(?:-L?\d+)?|:(\d+)(?::\d+)?)$/;
export const DOCUMENT_SOURCE = { local: 'local', remote: 'remote' } as const;
export type DocumentSource = typeof DOCUMENT_SOURCE[keyof typeof DOCUMENT_SOURCE];

export const LINK_OPEN = {
  submit: 'link-open:submit',
  openDocument: 'link-open:open-document',
  external: 'external',
  shelf: 'shelf',
  projectAttribute: 'data-link-project-id',
  viewAttribute: 'data-link-view-id',
  noteAttribute: 'data-link-note-id',
  destinationAttribute: 'data-link-destination',
  skillAttribute: 'data-link-skill-name',
  skillFileAttribute: 'data-link-skill-file',
  maxFileBytes: 1024 * 1024,
} as const;

export function linkSourceAttributes(projectId: string, viewId: string, note = false) {
  return { [LINK_OPEN.projectAttribute]: projectId, [note ? LINK_OPEN.noteAttribute : LINK_OPEN.viewAttribute]: viewId };
}

export interface LinkOpenInput {
  url: string;
  pathFormat?: 'literal';
  documentSource?: DocumentSource;
  reason: string;
  source: ExternalUrlIntentSource;
  destination?: 'shelf' | 'external';
  destinationProjectId?: string;
}

export interface TerminalPreviewInput {
  projectId: string;
  tabId: string;
  url: string;
  commandId?: number;
}

export type LinkOpenResult =
  | { kind: 'opened'; decision?: ExternalUrlIntentDecision }
  | { kind: 'web'; projectId: string; url: string }
  | { kind: 'document'; tab: DocumentTab }
  | { kind: 'message'; title: string; url: string }
  | { kind: 'file'; url: string; path: string; content: string; line?: number; canOpenDocument?: boolean };

export type LinkPreviewResult = Extract<LinkOpenResult, { kind: 'message' | 'file' }>;

export interface DocumentTab {
  projectId: string;
  url: string;
  partition: string;
  name: string;
  documentSource: DocumentSource;
}
