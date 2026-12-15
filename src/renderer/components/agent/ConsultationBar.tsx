import { useEffect, useState } from 'react';
import { CONSULTATION_FOLD_LABEL, type ConsultationSnapshot } from '@shared/agent-consultation';
import { providerLabel } from '@shared/agent-providers';
import { consultationDismissAction, isConsultationActive } from '../../consultationStore';
import { CheckIcon, CloseIcon } from '../icons';
import { PanelButton } from '../PanelContent';

const CONFIRM_DURATION_MS = 3_000;

export function consultationTitle(row: ConsultationSnapshot) {
  return [providerLabel(row.provider), row.confirmedModel ?? row.requestedModel].filter(Boolean).join(' · ');
}

function ConsultationRow({ row, selected, now, onView, onDismiss }: {
  row: ConsultationSnapshot;
  selected: boolean;
  now: number;
  onView: () => void;
  onDismiss: () => Promise<void>;
}) {
  const [armedUntil, setArmedUntil] = useState(0);
  const [dismissing, setDismissing] = useState(false);
  const [dismissError, setDismissError] = useState(false);
  const active = isConsultationActive(row.state);
  const armed = active && armedUntil > 0;
  useEffect(() => {
    if (!armedUntil) return;
    const timer = window.setTimeout(() => setArmedUntil(0), Math.max(0, armedUntil - Date.now()));
    return () => window.clearTimeout(timer);
  }, [armedUntil]);

  async function close() {
    const clickedAt = Date.now();
    if (consultationDismissAction(row.state, armedUntil, clickedAt) === 'arm') {
      setArmedUntil(clickedAt + CONFIRM_DURATION_MS);
      return;
    }
    setArmedUntil(0);
    setDismissing(true);
    setDismissError(false);
    try {
      await onDismiss();
    } catch {
      setDismissError(true);
      setDismissing(false);
    }
  }

  const elapsed = Math.max(0, Math.floor(((row.settledAt ?? now) - row.startedAt) / 1000));
  const activity = row.waitingForDelivery ? 'Waiting for current turn' :
    row.readyForReview ? ['Ready for review', row.hibernated ? 'Sleeping' : row.error].filter(Boolean).join(' · ') :
    row.hibernated ? 'Sleeping' : row.error ?? row.activity ?? row.state;
  const summary = dismissError ? 'Could not dismiss consultation.' : `${activity} · ${elapsed}s`;
  const title = consultationTitle(row);
  return (
    <li className={`agent-task-row agent-consultation-row agent-consultation-${row.hibernated ? 'sleeping' : row.state}`}>
      <span className="agent-task-icon" aria-label={row.hibernated ? 'Sleeping' : row.state} role="img">
        {active ? <span className="agent-loading-spinner agent-task-spinner" /> :
          row.hibernated ? <span aria-hidden="true">☾</span> :
          row.state === 'completed' ? <CheckIcon size={14} /> :
          row.state === 'failed' ? <CloseIcon size={14} /> : <span aria-hidden="true">·</span>}
      </span>
      <strong className="agent-consultation-label">{CONSULTATION_FOLD_LABEL}</strong>
      <span className="agent-consultation-provider" title={title}>{title}</span>
      <span className="agent-consultation-summary" title={summary}>{summary}</span>
      {row.state !== 'failed' && <PanelButton aria-pressed={selected} onClick={onView}>View</PanelButton>}
      <PanelButton
        variant={armed ? 'danger' : 'icon'}
        aria-label={armed ? 'Confirm end consultation' : active ? 'End consultation' : 'Dismiss consultation'}
        disabled={dismissing}
        onClick={() => void close()}
      >
        {armed ? 'End?' : <CloseIcon size={14} />}
      </PanelButton>
    </li>
  );
}

export function ConsultationBar({ rows, listError, selectedId, onView, onDismiss }: {
  rows: ConsultationSnapshot[];
  listError?: string;
  selectedId: string | null;
  onView: (id: string) => void;
  onDismiss: (id: string) => Promise<void>;
}) {
  const [now, setNow] = useState(Date.now);
  const active = rows.some(row => isConsultationActive(row.state));
  useEffect(() => {
    if (!active) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1_000);
    return () => window.clearInterval(timer);
  }, [active]);
  if (!rows.length && !listError) return null;
  return (
    <section className="agent-tasks-panel agent-consultation-bar" aria-label="Consultations">
      {listError && <div role="status" className="agent-task-error">{listError}</div>}
      <ul>
        {rows.map(row => (
          <ConsultationRow key={row.consultationId} row={row} now={now}
            selected={row.consultationId === selectedId} onView={() => onView(row.consultationId)}
            onDismiss={() => onDismiss(row.consultationId)} />
        ))}
      </ul>
    </section>
  );
}
