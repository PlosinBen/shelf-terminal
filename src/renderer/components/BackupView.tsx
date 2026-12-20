import { PanelActionBar, PanelButton, PanelEmptyState, PanelFilterBar, StatusBadge } from './PanelContent';
import { useEffect, useLayoutEffect, useRef, useState, type Ref } from 'react';
import { tabFieldScope } from '../utils/workspace-tab';
import type { BackupCategoryIssue, BackupComparisonResult, BackupExpectedRevisions, BackupItemComparison, BackupItemSummary, ConfigBackupBinding } from '@shared/config-backup';
import {
  beginBackupConfigEdit,
  cancelBackupConfigEdit,
  getBackupPanelSnapshot,
  isBackupConfigDirty,
  selectAllValidImportItems,
  setBackupActiveTab,
  acceptBackupComparison,
  failImportPanelRequest,
  startImportSourceDiscovery,
  startImportSourceLoad,
  startImportApply,
  startBackupPanelRequest,
  toggleBackupItemSelection,
  toggleImportItemSelection,
  updateBackupConfigDraft,
  updateImportUrl,
  useBackupPanelStore,
} from '../backup-panel-store';
import { emitBackup } from '../events';
import { RightPanel, RightPanelIconButton } from './RightPanel';
import { closeRightSidebar } from '../store';
import { BackupPreview, type BackupPreviewState } from './BackupPreview';
import { ChevronDownIcon, DiffIcon, EditIcon, InfoIcon, RefreshIcon } from './icons';

export function requestBackupPanelLoad(): void {
  emitBackup('backup:load-local', startBackupPanelRequest('load'));
}

export function requestBackupSettingsSave(settings: ConfigBackupBinding): void {
  emitBackup('backup:save-settings', {
    ...startBackupPanelRequest('save-settings'),
    settings,
  });
}

export function requestBackupRun(selectedIds: string[], expected: BackupExpectedRevisions): void {
  emitBackup('backup:run', {
    ...startBackupPanelRequest('run'),
    selectedIds,
    expected,
  });
}

export function requestImportSourceDiscovery(): void {
  const snapshot = getBackupPanelSnapshot();
  emitBackup('backup:find-import-sources', {
    ...startImportSourceDiscovery(),
    remoteUrl: snapshot.importUrl,
  });
}

export function requestImportSourceLoad(sourceRevision: string, preserve = false): void {
  const snapshot = getBackupPanelSnapshot();
  const token = startImportSourceLoad(sourceRevision, preserve);
  if (!sourceRevision) return;
  emitBackup('backup:load-import-source', {
    ...token,
    remoteUrl: snapshot.importUrl,
    sourceRevision,
  });
}

export function requestImportApply(): void {
  const snapshot = getBackupPanelSnapshot();
  if (snapshot.importError || !snapshot.importSourceRevision || snapshot.importSelectedIds.length === 0) return;
  const expected = selectedRevisions(snapshot.importSelectedIds, snapshot.importItems ?? []);
  if (!expected) return;
  emitBackup('backup:apply-import', {
    ...startImportApply(),
    remoteUrl: snapshot.importUrl,
    sourceRevision: snapshot.importSourceRevision,
    selectedIds: snapshot.importSelectedIds,
    expected,
  });
}

function ImportFailureDetails({
  failure,
}: {
  failure: NonNullable<ReturnType<typeof getBackupPanelSnapshot>['importFailure']>;
}) {
  const phase = failure.phase[0].toUpperCase() + failure.phase.slice(1);
  const rollback = failure.rollback === 'not-needed'
    ? 'Not needed'
    : failure.rollback === 'completed' ? 'Completed' : 'Failed';
  return (
    <div className="import-failure" role="alert">
      <strong>{phase} failed</strong>
      {failure.itemId && <span>Item: {failure.itemId}</span>}
      <span>{failure.message}</span>
      <span>Rollback: {rollback}</span>
    </div>
  );
}

type ComparedItem = BackupItemSummary & { comparison?: BackupItemComparison };
type Panel = ReturnType<typeof getBackupPanelSnapshot>;

function selectedRevisions(ids: string[], items: ComparedItem[]): BackupExpectedRevisions | null {
  const versions = new Map(items.map(item => [item.id, item.comparison?.revision]));
  const pairs = ids.map(id => [id, versions.get(id)] as const);
  return pairs.every((pair): pair is readonly [string, string] => typeof pair[1] === 'string')
    ? Object.fromEntries(pairs)
    : null;
}

export function BackupView() {
  const panel = useBackupPanelStore();
  const [refresh, setRefresh] = useState(0);
  const [importEditing, setImportEditing] = useState(false);
  const [comparison, setComparison] = useState<{
    key: string; data?: BackupComparisonResult; error?: string;
  }>();
  const [preview, setPreview] = useState<BackupPreviewState>();
  const previewOrigin = useRef<HTMLButtonElement>(null);
  const backupScroll = useRef<HTMLDivElement>(null);
  const readingPositions = useRef<{ list: HTMLElement; id?: string; offset: number; scrollTop: number }[]>([]);
  const [comparisonPending, setComparisonPending] = useState(false);
  const previewRequest = useRef({ sequence: 0 }).current;
  const running = panel.busy === 'run' || panel.busy === 'apply-import';
  const backup = panel.activeTab === 'backup';
  const configured = Boolean(panel.binding?.remoteUrl);
  const compareKey = JSON.stringify([panel.sessionRevision, panel.inventoryRevision, refresh]);
  const canCompare = backup && panel.loaded && configured && !panel.configEditing;
  const collecting = canCompare && (comparisonPending || comparison?.key !== compareKey);
  const comparisonError = comparison?.key === compareKey ? comparison.error : undefined;
  const currentComparison = comparison?.data;

  useEffect(() => {
    requestBackupPanelLoad();
  }, [panel.sessionRevision]);

  useEffect(() => {
    if (!canCompare) return;
    let active = true;
    setComparisonPending(true);
    const session = panel.sessionRevision;
    void window.shelfApi.configBackup.compare().then(data => {
      if (!active) return;
      readingPositions.current = Array.from(backupScroll.current?.querySelectorAll<HTMLElement>('.backup-group-rows') ?? [])
        .filter(list => list.scrollTop > 0)
        .map(list => {
          const top = list.getBoundingClientRect().top;
          const firstVisible = Array.from(list.querySelectorAll<HTMLElement>('[data-backup-item]'))
            .find(row => row.getBoundingClientRect().bottom > top);
          return {
            list,
            id: firstVisible?.dataset.backupItem,
            offset: firstVisible ? firstVisible.getBoundingClientRect().top - top : 0,
            scrollTop: list.scrollTop,
          };
        });
      if (!acceptBackupComparison(session, data.items, data.issues)) {
        readingPositions.current = [];
        return;
      }
      setComparison({ key: compareKey, data });
    }, () => {
      if (active) setComparison({
        key: compareKey,
        error: 'Could not compare with the backup. Refresh comparison to retry.',
      });
    }).finally(() => {
      if (active) setComparisonPending(false);
    });
    return () => { active = false; };
  }, [canCompare, compareKey, panel.sessionRevision]);

  useLayoutEffect(() => {
    for (const { list, id, offset, scrollTop } of readingPositions.current) {
      if (!list.isConnected) continue;
      const row = id ? list.querySelector(`[data-backup-item="${CSS.escape(id)}"]`) : null;
      list.scrollTop = row
        ? list.scrollTop + row.getBoundingClientRect().top - list.getBoundingClientRect().top - offset
        : scrollTop;
    }
    readingPositions.current = [];
  }, [comparison]);

  const previewContext = JSON.stringify([
    panel.sessionRevision, panel.activeTab, panel.importUrl, panel.importSourceRevision,
    panel.configEditing, importEditing, compareKey,
  ]);
  useEffect(() => {
    return () => { previewRequest.sequence++; };
  }, [previewContext, previewRequest]);

  const closePreview = () => {
    previewRequest.sequence++;
    setPreview(undefined);
  };
  useLayoutEffect(() => {
    if (preview) return;
    previewOrigin.current?.focus({ preventScroll: true });
    previewOrigin.current = null;
  }, [preview]);

  const showPreview = async (item: ComparedItem, trigger: HTMLButtonElement) => {
    const revision = item.comparison?.revision;
    if (!revision) return;
    previewOrigin.current = trigger;
    const seq = ++previewRequest.sequence;
    setPreview({ item });
    try {
      const diff = await window.shelfApi.configBackup.preview(backup
        ? { direction: 'backup', itemId: item.id, revision }
        : { direction: 'import', itemId: item.id, revision, remoteUrl: panel.importUrl,
            sourceRevision: panel.importSourceRevision! });
      if (previewRequest.sequence === seq) setPreview({ item, diff });
    } catch {
      if (previewRequest.sequence !== seq) return;
      if (!backup) {
        failImportPanelRequest(panel, 'Preview unavailable. Review current comparison to update the preview.');
      }
      setPreview({
        item,
        error: backup
          ? 'Preview unavailable. Refresh the comparison and review the latest changes.'
          : 'Preview unavailable. Close this preview and choose Review current comparison.',
      });
    }
  };

  const backupItems: ComparedItem[] = panel.items.map(item => ({
    ...item, comparison: currentComparison?.comparisons[item.id],
  }));
  const importSource = panel.importSources?.find(source => source.sourceRevision === panel.importSourceRevision);
  const showImportList = Boolean(importSource && panel.importItems && !importEditing);

  return (
    <RightPanel className="backup-view" aria-label="Backup"
      onRequestClose={() => closeRightSidebar('backup')}
      header={<span className="right-panel-title">Backup</span>}
      headerTrailing={canCompare && (
        <RightPanelIconButton label="Refresh comparison" icon={RefreshIcon}
          aria-busy={collecting} disabled={collecting || running}
          onClick={() => setRefresh(value => value + 1)} />
      )}
    >
      <PanelFilterBar className="backup-panel-tabs" role="tablist" aria-label="Backup operations">
        {(['backup', 'import'] as const).map(tab => (
          <PanelButton key={tab} className="backup-panel-tab" role="tab"
            aria-selected={panel.activeTab === tab} disabled={running || panel.busy === 'save-settings'}
            onClick={() => { closePreview(); setBackupActiveTab(tab); }}>
            {tab === 'backup' ? 'Back up' : 'Import'}
          </PanelButton>
        ))}
      </PanelFilterBar>
      <div className="backup-panel-body" role="tabpanel">
        {!panel.loaded ? <p className="web-settings-hint">Loading…</p> : backup ? (
          !configured || panel.configEditing ? <BackupSettings panel={panel} /> : (
            <ComparisonList key={JSON.stringify(panel.binding)} direction="backup" label={panel.binding?.machineLabel || 'Unnamed'}
              items={backupItems} selectedIds={panel.selectedIds} running={running} scrollRef={backupScroll}
              pending={collecting} comparisonError={comparisonError} status={panel.status} error={panel.error}
              issues={panel.issues}
              onEdit={beginBackupConfigEdit} onToggle={toggleBackupItemSelection}
              onPreview={showPreview} onRun={expected => {
                requestBackupRun(panel.selectedIds, expected);
              }} />
          )
        ) : showImportList ? (
          <ComparisonList key={panel.importSourceRevision} direction="import" label={importSource!.machineLabel}
            items={panel.importItems!} selectedIds={panel.importSelectedIds} running={running}
            status={panel.importStatus} error={panel.importError} failure={panel.importFailure}
            pending={panel.busy === 'load-import-source'}
            onReview={() => requestImportSourceLoad(panel.importSourceRevision!, true)}
            issues={panel.importIssues}
            onEdit={() => setImportEditing(true)} onToggle={toggleImportItemSelection}
            onPreview={showPreview} onRun={requestImportApply} />
        ) : <ImportSourceForm panel={panel} editing={importEditing}
          onCancel={() => setImportEditing(false)} onSource={() => setImportEditing(false)} />}
      </div>
      {preview && <BackupPreview key={preview.item.id} direction={panel.activeTab} preview={preview}
        close={closePreview} />}
    </RightPanel>
  );
}

function BackupSettings({ panel }: { panel: Panel }) {
  const saving = panel.busy === 'save-settings';
  return (
    <section className="backup-config-form" {...tabFieldScope}>
      <div className="backup-scroll backup-form-fields">
        <h3>{panel.binding?.remoteUrl ? 'Backup settings' : 'Set up backup'}</h3>
        <label className="backup-field">
          <span className="backup-field-label">Backup URL</span>
          <input className="backup-input" value={panel.configDraft.remoteUrl}
            onChange={event => updateBackupConfigDraft({ remoteUrl: event.target.value })} />
        </label>
        <label className="backup-field">
          <span className="backup-field-label">Backup name</span>
          <input className="backup-input" value={panel.configDraft.machineLabel}
            onChange={event => updateBackupConfigDraft({ machineLabel: event.target.value })} />
          <span className="backup-field-hint">Display name shown when importing.</span>
        </label>
      </div>
      {panel.error && <p className="backup-status backup-status-err" role="alert">{panel.error}</p>}
      <PanelActionBar className="backup-actions">
        {panel.configEditing && <PanelButton size="standard" disabled={saving} onClick={cancelBackupConfigEdit}>Cancel</PanelButton>}
        <PanelButton size="standard" variant="primary" disabled={saving || !isBackupConfigDirty(panel)}
          onClick={() => requestBackupSettingsSave(panel.configDraft)}>{saving ? 'Saving…' : 'Save settings'}</PanelButton>
      </PanelActionBar>
    </section>
  );
}

function ImportSourceForm({ panel, editing, onCancel, onSource }: {
  panel: Panel; editing: boolean; onCancel: () => void; onSource: () => void;
}) {
  const finding = panel.busy === 'find-import-sources';
  return (
    <section className="import-panel" {...tabFieldScope}>
      <div className="backup-scroll backup-form-fields">
        <h3>Find a backup</h3>
        <label className="backup-field">
          <span className="backup-field-label">Backup URL</span>
          <input className="backup-input" value={panel.importUrl}
            onChange={event => updateImportUrl(event.target.value)} />
        </label>
        {panel.importSources?.length === 0 && <PanelEmptyState>No Shelf backups found at this remote.</PanelEmptyState>}
        {!!panel.importSources?.length && (
          <label className="backup-field">
            <span className="backup-field-label">Backup source</span>
            <select className="backup-input import-source" value={panel.importSourceRevision ?? ''}
              onChange={event => { requestImportSourceLoad(event.target.value); onSource(); }}>
              <option value="">Choose a backup…</option>
              {panel.importSources.map(source => (
                <option key={source.sourceRevision} value={source.sourceRevision}>
                  {source.machineLabel}{source.isSelf ? ' (this machine)' : ''}
                </option>
              ))}
            </select>
          </label>
        )}
        {panel.busy === 'load-import-source' && <p role="status">Loading source…</p>}
        {panel.importError && <p className="backup-status backup-status-err" role="alert">{panel.importError}</p>}
      </div>
      <PanelActionBar className="backup-actions">
        {editing && panel.importItems && <PanelButton size="standard" onClick={onCancel}>Cancel</PanelButton>}
        <PanelButton size="standard" variant="primary" disabled={finding || !panel.importUrl.trim()}
          onClick={requestImportSourceDiscovery}>{finding ? 'Finding…' : 'Find backups'}</PanelButton>
      </PanelActionBar>
    </section>
  );
}

function ComparisonList({ direction, label, items, selectedIds, running, pending, comparisonError,
  status, error, issues, failure, onEdit, onToggle, onPreview, onRun, onReview, scrollRef }: {
  direction: 'backup' | 'import'; label: string; items: ComparedItem[]; selectedIds: string[];
  running: boolean; pending?: boolean; comparisonError?: string; status: string | null;
  error: string | null; issues: BackupCategoryIssue[]; failure?: Panel['importFailure'];
  onEdit: () => void; onToggle: (id: string) => void; onPreview: (item: ComparedItem, trigger: HTMLButtonElement) => void;
  onRun: (expected: BackupExpectedRevisions) => void; onReview?: () => void;
  scrollRef?: Ref<HTMLDivElement>;
}) {
  const backup = direction === 'backup';
  const selected = new Set(selectedIds);
  const expected = selectedRevisions(selectedIds, items);
  const changesKnown = expected && (backup || (!pending && !error));
  const changes = items.filter(item => selected.has(item.id) && isChanged(item)).length;
  return (
    <section className="backup-config-summary">
      <div className="backup-destination">
        <span>{backup ? 'Backup name' : 'Import from'}</span>
        <strong title={label}>{label}</strong>
        <RightPanelIconButton label={backup ? 'Edit backup settings' : 'Change backup source'}
          icon={EditIcon} disabled={running} onClick={onEdit} />
      </div>
      {!backup && <div className="backup-import-actions">
        <span>Selected items replace local copies.</span>
        <PanelButton variant="secondary" disabled={running || items.every(item => !item.valid || selected.has(item.id))}
          onClick={selectAllValidImportItems}>Select all</PanelButton>
      </div>}
      <div ref={scrollRef} className="backup-scroll backup-groups" role="region" aria-label={backup ? 'Backup selection' : 'Import selection'}>
        <ComparisonGroup title="Skills" items={items.filter(item => item.kind === 'skill')}
          selected={selected} onToggle={onToggle} onPreview={onPreview} running={running}
          preserveExpansion={backup} comparing={pending} issue={issues.find(issue => issue.scope === 'skill')?.message} />
        <ComparisonGroup title="MCP servers" items={items.filter(item => item.kind === 'mcp')}
          selected={selected} onToggle={onToggle} onPreview={onPreview} running={running}
          preserveExpansion={backup} comparing={pending} issue={issues.find(issue => issue.scope === 'mcp')?.message} />
      </div>
      {pending && <p className="backup-status" role="status">Comparing…</p>}
      {status && <p className="backup-status backup-status-ok" role="status">{status}</p>}
      {(error || comparisonError) && (
        <p className="backup-status backup-status-err" role="alert">{error || comparisonError}</p>
      )}
      {failure && <ImportFailureDetails failure={failure} />}
      {onReview && !pending && (failure || error) && (
        <PanelButton className="backup-review" onClick={onReview}>Review current comparison</PanelButton>
      )}
      <PanelActionBar className="backup-actions">
        <span className="backup-totals">{selected.size} selected{selected.size > 0 && (changesKnown
          ? ' · ' + changes + ' will change' : ' · Changes unknown')}</span>
        <PanelButton variant="primary" disabled={running || pending || !!comparisonError || !!error && !backup || !selected.size || !expected}
          onClick={() => { if (expected) onRun(expected); }}>
          {backup ? (running ? 'Backing up…' : 'Back up now') :
            running ? 'Importing…' : selected.size ? 'Import ' + selected.size + (selected.size === 1 ? ' item' : ' items') : 'Import'}
        </PanelButton>
      </PanelActionBar>
    </section>
  );
}

function isChanged(item: ComparedItem): boolean {
  return item.comparison?.status === 'modified' || item.comparison?.status === 'new';
}

function itemPriority(item: ComparedItem): number {
  if (!item.valid) return 2;
  switch (item.comparison?.status) {
    case 'modified': return 0;
    case 'new': return 1;
    case 'unchanged': return 4;
    default: return 3;
  }
}

function ComparisonGroup({ title, items, selected, running, issue, onToggle, onPreview,
  comparing, preserveExpansion }: {
  title: string; items: ComparedItem[]; selected: Set<string>; running: boolean; issue?: string;
  comparing?: boolean; preserveExpansion: boolean;
  onToggle: (id: string) => void; onPreview: (item: ComparedItem, trigger: HTMLButtonElement) => void;
}) {
  const [expanded, setExpanded] = useState<boolean>();
  const [detail, setDetail] = useState<string>();
  const valid = items.filter(item => item.valid);
  const invalid = items.length - valid.length;
  const modified = valid.filter(item => item.comparison?.status === 'modified').length;
  const fresh = valid.filter(item => item.comparison?.status === 'new').length;
  const unknown = valid.length - valid.filter(item => item.comparison?.revision).length;
  const autoOpen = Boolean(invalid || modified || fresh || unknown || issue);
  const compared = items.some(item => item.comparison !== undefined);
  useEffect(() => {
    if (preserveExpansion && compared && !comparing) setExpanded(value => value ?? autoOpen);
  }, [autoOpen, compared, comparing, preserveExpansion]);
  const open = expanded ?? autoOpen;
  return (
    <section className="backup-selection-group">
      <button type="button" className="backup-group-header" aria-expanded={open} onClick={() => setExpanded(!open)}>
        <ChevronDownIcon size={14} /><span>{title}</span>
        <span className="backup-group-count">
          {!open && <>
            {invalid > 0 && <StatusBadge tone="danger">{invalid} invalid</StatusBadge>}
            {modified > 0 && <StatusBadge tone="warning">{modified} modified</StatusBadge>}
            {fresh > 0 && <StatusBadge tone="success">{fresh} new</StatusBadge>}
            {unknown > 0 && <span>{unknown} unknown</span>}
            {!invalid && !modified && !fresh && !unknown && !issue && <span>No changes</span>}
          </>}
          {valid.filter(item => selected.has(item.id)).length} / {valid.length}
        </span>
      </button>
      {open && <div className="backup-group-rows">
        {issue && <p className="import-category-issue" role="alert">{issue}</p>}
        {items.length === 0 && !issue && <p className="web-settings-hint backup-row-detail">None found.</p>}
        {[...items].sort((a, b) => itemPriority(a) - itemPriority(b)).map(item => (
          <div key={item.id} data-backup-item={item.id} className="backup-item">
            <div className="backup-item-row">
              <label className="backup-check">
                <input type="checkbox" checked={item.valid && selected.has(item.id)}
                  disabled={running || !item.valid} onChange={() => onToggle(item.id)} />
                <span className="backup-check-title">{item.name}</span>
              </label>
              {!item.valid ? <StatusBadge tone="danger">Invalid</StatusBadge>
                : item.comparison?.status === 'modified' ? (
                  <button type="button" className="backup-modified" disabled={running || comparing}
                    aria-label={'Modified · View diff for ' + item.name} onClick={event => onPreview(item, event.currentTarget)}>
                    <DiffIcon size={13} /> Modified
                  </button>
                ) : item.comparison?.status === 'new' ? <StatusBadge tone="success">New</StatusBadge>
                  : item.comparison?.status === 'unknown' ? <span className="backup-row-unknown">Unknown</span> : null}
              {item.valid && item.detail && (
                <RightPanelIconButton label={(detail === item.id ? 'Hide' : 'Show') + ' details for ' + item.name}
                  icon={InfoIcon} aria-pressed={detail === item.id}
                  onClick={() => setDetail(detail === item.id ? undefined : item.id)} />
              )}
            </div>
            {!item.valid ? <p className="backup-row-detail backup-status-err">{item.invalidReason}</p>
              : <>{item.comparison?.reason && <p className="backup-row-detail">{item.comparison.reason}</p>}
                {detail === item.id && <p className="backup-row-detail">{item.detail}</p>}</>}
          </div>
        ))}
      </div>}
    </section>
  );
}
