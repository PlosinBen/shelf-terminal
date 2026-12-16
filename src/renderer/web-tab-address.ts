import { FILE_LINE_SUFFIX, HTML_DOCUMENT_EXTENSIONS, MARKDOWN_DOCUMENT_EXTENSIONS } from '@shared/link-open-intent';

const documentExtensions = [...HTML_DOCUMENT_EXTENSIONS, ...MARKDOWN_DOCUMENT_EXTENSIONS];

export function classifyWebTabAddress(input: string): { kind: 'document' | 'web'; url: string } | null {
  const url = input.trim();
  if (!url) return null;
  if (/^https?:\/\//i.test(url)) return { kind: 'web', url };
  if (/^(?:file:\/\/|\/|~\/|[a-z]:[\\/]|\.\.?[\\/])/i.test(url)) return { kind: 'document', url };

  const filename = url.replace(FILE_LINE_SUFFIX, '').toLowerCase();
  if (!/^[a-z][a-z0-9+.-]*:/i.test(filename) && documentExtensions.some(ext => filename.endsWith(ext))) {
    return { kind: 'document', url };
  }
  return { kind: 'web', url: `https://${url}` };
}
