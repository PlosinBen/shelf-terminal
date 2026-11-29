import { useEffect, useRef, type RefObject } from 'react';
import type { AgentImageAttachment, Connection } from '@shared/types';
import { parseDataTransfer, type PastedItem } from '../utils/parse-data-transfer';

type FileItem = Extract<PastedItem, { kind: 'file' }>;

export interface AttachmentUpload {
  file: File;
  /** Absolute remote path where the file was written. */
  remotePath: string;
  /** Path relative to cwd when the upload lives under it, otherwise absolute. */
  displayPath: string;
}

export interface ImageAttachmentUpload extends AttachmentUpload {
  dataUrl: string;
  attachment: AgentImageAttachment;
}

export interface UseAttachmentPasteOpts {
  connection: Connection;
  cwd: string;
  maxUploadSizeMB?: number;
  /** Called with successfully uploaded non-image files (or all files if onImages
   * is not provided). Callers should display a badge / write the path somewhere. */
  onUpload: (uploads: AttachmentUpload[]) => void;
  /** Optional — if provided, image files are uploaded like other files and also
   * returned with a renderer-local data URL for preview/history. */
  onImages?: (images: ImageAttachmentUpload[]) => void;
}

function readFileAsDataUrl(file: File): Promise<string | null> {
  return new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : null);
    reader.onerror = () => resolve(null);
    reader.readAsDataURL(file);
  });
}

async function uploadFiles(files: File[], opts: UseAttachmentPasteOpts): Promise<AttachmentUpload[]> {
  const limitMB = opts.maxUploadSizeMB ?? 50;
  const maxBytes = limitMB * 1024 * 1024;

  const accepted: File[] = [];
  const oversized: File[] = [];
  for (const f of files) {
    if (f.size > maxBytes) oversized.push(f);
    else accepted.push(f);
  }

  if (oversized.length > 0) {
    const list = oversized
      .map((f) => `• ${f.name} (${(f.size / 1024 / 1024).toFixed(1)} MB)`)
      .join('\n');
    void window.shelfApi.dialog.warn(
      'File too large',
      `The following file(s) exceed the ${limitMB} MB upload limit and were skipped:\n\n${list}\n\nYou can change the limit in Settings.`,
    );
  }

  if (accepted.length === 0) return [];

  const results = await Promise.all(
    accepted.map(async (f) => {
      try {
        const buffer = await f.arrayBuffer();
        const result = await window.shelfApi.connector.uploadFile(opts.connection, opts.cwd, f.name, buffer);
        return { file: f, result };
      } catch (err: any) {
        return { file: f, result: { ok: false as const, reason: err?.message ?? String(err) } };
      }
    }),
  );

  const uploads: AttachmentUpload[] = [];
  const failures: { name: string; reason: string }[] = [];
  const cwdPrefix = opts.cwd.replace(/\/+$/, '') + '/';
  for (const { file, result } of results) {
    if (result.ok) {
      const displayPath = result.remotePath.startsWith(cwdPrefix)
        ? result.remotePath.slice(cwdPrefix.length)
        : result.remotePath;
      uploads.push({ file, remotePath: result.remotePath, displayPath });
    } else {
      failures.push({ name: file.name, reason: result.reason });
    }
  }

  if (failures.length > 0) {
    const list = failures.map((f) => `• ${f.name}: ${f.reason}`).join('\n');
    void window.shelfApi.dialog.warn('Upload failed', list);
  }

  return uploads;
}

/**
 * Binds paste + drop handlers on the ref'd element. Paste ignores the browser's
 * rich-text copy (text/html) so xterm-style text paste still works; only file
 * attachments are intercepted.
 */
export function useAttachmentPaste(
  ref: RefObject<HTMLElement | null>,
  opts: UseAttachmentPasteOpts,
  enabled = true,
): void {
  const optsRef = useRef(opts);
  optsRef.current = opts;

  useEffect(() => {
    if (!enabled) return;
    const el = ref.current;
    if (!el) return;

    async function routeFiles(fileItems: FileItem[]) {
      const current = optsRef.current;
      const extractImages = !!current.onImages;
      const toUpload: File[] = [];
      const imageFiles: File[] = [];
      const imageDataUrls = new Map<File, string>();

      for (const item of fileItems) {
        if (extractImages && item.isImage) {
          const url = await readFileAsDataUrl(item.file);
          if (url) {
            imageFiles.push(item.file);
            imageDataUrls.set(item.file, url);
          }
        } else {
          toUpload.push(item.file);
        }
      }

      if (imageFiles.length > 0) {
        const uploads = await uploadFiles(imageFiles, current);
        const imageUploads = uploads
          .map((u): ImageAttachmentUpload | null => {
            const dataUrl = imageDataUrls.get(u.file);
            if (!dataUrl) return null;
            return {
              ...u,
              dataUrl,
              attachment: {
                kind: 'image',
                path: u.remotePath,
                displayPath: u.displayPath,
                name: u.file.name,
                mimeType: u.file.type || 'image/png',
                size: u.file.size,
              },
            };
          })
          .filter((u): u is ImageAttachmentUpload => u !== null);
        if (imageUploads.length > 0) current.onImages?.(imageUploads);
      }
      if (toUpload.length > 0) {
        const uploads = await uploadFiles(toUpload, current);
        if (uploads.length > 0) current.onUpload(uploads);
      }
    }

    function extractFileItems(data: DataTransfer | null): FileItem[] {
      return parseDataTransfer(data).filter(
        (i): i is FileItem => i.kind === 'file',
      );
    }

    const handlePaste = async (e: ClipboardEvent) => {
      // Many sources (browsers, chat apps, macOS screenshot utilities) place
      // an image/<mime> *and* a text/html preview on the clipboard at the
      // same time. Rule: if there's a file, we own the paste; otherwise let
      // the native handler put the text in.
      const fileItems = extractFileItems(e.clipboardData);
      if (fileItems.length === 0) return; // pure text → browser handles
      console.debug('[useAttachmentPaste] paste intercepted', { files: fileItems.length });
      e.preventDefault();
      await routeFiles(fileItems);
    };

    const handleDragOver = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
      }
    };

    const handleDrop = async (e: DragEvent) => {
      const fileItems = extractFileItems(e.dataTransfer);
      if (fileItems.length === 0) return;
      e.preventDefault();
      await routeFiles(fileItems);
    };

    el.addEventListener('paste', handlePaste, true);
    el.addEventListener('dragover', handleDragOver);
    el.addEventListener('drop', handleDrop);
    return () => {
      el.removeEventListener('paste', handlePaste, true);
      el.removeEventListener('dragover', handleDragOver);
      el.removeEventListener('drop', handleDrop);
    };
  }, [ref, enabled]);
}
