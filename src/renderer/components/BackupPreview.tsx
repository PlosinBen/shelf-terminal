import { useState } from 'react';
import type { BackupDiff, BackupItemSummary } from '@shared/config-backup';
import { PanelButton, StatusBadge } from './PanelContent';
import { ShelfModalSurface } from './ShelfModalSurface';

export interface BackupPreviewState {
  item: BackupItemSummary;
  diff?: BackupDiff;
  error?: string;
}

const fileChangeTone = { added: 'success', modified: 'warning', removed: 'danger' } as const;

export function BackupPreview({ direction, preview, close }: {
  direction: 'backup' | 'import'; preview: BackupPreviewState; close: () => void;
}) {
  const [split, setSplit] = useState(false);
  const destination = direction === 'backup' ? 'Backup' : 'Local';
  return (
    <ShelfModalSurface className="backup-preview-surface modal-centered" innerDialog
      initialFocus=".backup-preview-close" dismiss={close}>
      <div className="backup-preview" role="dialog" aria-modal="true" aria-label={'Diff for ' + preview.item.name}>
        <header>
          <h3>{preview.item.name}</h3>
          <PanelButton className="backup-preview-close" onClick={close}>Close</PanelButton>
        </header>
        {preview.error ? <p role="alert">{preview.error}</p> : !preview.diff ? <p role="status">Loading diff…</p> : (
          <>
            <div className="backup-preview-controls">
              <span>{destination} before → {destination.toLowerCase()} after</span>
              <PanelButton variant="selection" aria-pressed={!split} onClick={() => setSplit(false)}>Unified</PanelButton>
              <PanelButton variant="selection" aria-pressed={split} onClick={() => setSplit(true)}>Split</PanelButton>
            </div>
            {preview.item.kind === 'skill' && preview.diff.files.some(file => file.change === 'removed') && (
              <p>Replacing this whole Skill removes the files marked Removed.</p>
            )}
            {preview.item.kind === 'mcp' && <p>Server configuration values are masked.</p>}
            {preview.diff.truncated && <p>Only the first 100 changed files are shown.</p>}
            <div className="backup-preview-scroll">
              {preview.diff.files.map(file => (
                <section key={file.path}>
                  <h4>{file.path} <StatusBadge tone={fileChangeTone[file.change]}>{file.change}</StatusBadge></h4>
                  {file.executable && <p>{file.executable.after ? 'Executable permission added.' : 'Executable permission removed.'}</p>}
                  <DiffText file={file} split={split} />
                </section>
              ))}
            </div>
          </>
        )}
      </div>
    </ShelfModalSurface>
  );
}

interface DiffLine {
  text: string;
  change?: 'added' | 'removed';
}

const maxDiffCells = 250_000;

function diffLines(before: string[], after: string[]): { lines: DiffLine[]; coarse: boolean } {
  let prefix = 0;
  const minLength = Math.min(before.length, after.length);
  while (prefix < minLength && before[prefix] === after[prefix]) prefix++;
  let suffix = 0;
  while (suffix < minLength - prefix && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;

  const oldLines = before.slice(prefix, before.length - suffix);
  const newLines = after.slice(prefix, after.length - suffix);
  const columns = newLines.length + 1;
  const cells = (oldLines.length + 1) * columns;
  const lines: DiffLine[] = before.slice(0, prefix).map(text => ({ text }));
  const coarse = cells > maxDiffCells;
  if (coarse) {
    lines.push(...oldLines.map(text => ({ text, change: 'removed' as const })));
    lines.push(...newLines.map(text => ({ text, change: 'added' as const })));
  } else {
    const lengths = new Uint16Array(cells);
    for (let i = oldLines.length - 1; i >= 0; i--) {
      for (let j = newLines.length - 1; j >= 0; j--) {
        const index = i * columns + j;
        lengths[index] = oldLines[i] === newLines[j]
          ? 1 + lengths[index + columns + 1]
          : Math.max(lengths[index + columns], lengths[index + 1]);
      }
    }

    let i = 0;
    let j = 0;
    while (i < oldLines.length || j < newLines.length) {
      if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
        lines.push({ text: oldLines[i++] });
        j++;
      } else if (i < oldLines.length && (j === newLines.length
        || lengths[(i + 1) * columns + j] >= lengths[i * columns + j + 1])) {
        lines.push({ text: oldLines[i++], change: 'removed' });
      } else {
        lines.push({ text: newLines[j++], change: 'added' });
      }
    }
  }
  lines.push(...before.slice(before.length - suffix).map(text => ({ text })));
  return { lines, coarse };
}

function DiffText({ file, split }: { file: BackupDiff['files'][number]; split: boolean }) {
  const before = file.change === 'added' ? '' : file.before;
  const after = file.change === 'removed' ? '' : file.after;
  if (before === undefined || after === undefined) return <p>Text preview unavailable for this file.</p>;
  if (before === after) {
    if (file.executable) return null;
    return <pre>{before || 'Changed file has no visible text differences.'}</pre>;
  }

  const { lines, coarse } = diffLines(before ? before.split('\n') : [], after ? after.split('\n') : []);
  const render = (line: DiffLine, index: number) => (
    <span className={line.change ? 'backup-diff-line ' + line.change : 'backup-diff-line'} key={index}>
      {line.change === 'removed' ? '− ' : line.change === 'added' ? '+ ' : '  '}{line.text}{'\n'}
    </span>
  );
  return <>
    {coarse && <p>Large changed section shown as a replacement.</p>}
    {split ? <div className="backup-diff-split">
      <pre aria-label="Before">{lines.filter(line => line.change !== 'added').map(render)}</pre>
      <pre aria-label="After">{lines.filter(line => line.change !== 'removed').map(render)}</pre>
    </div> : <pre>{lines.map(render)}</pre>}
  </>;
}
