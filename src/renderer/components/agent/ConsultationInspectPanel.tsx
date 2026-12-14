import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ConsultationSnapshot } from '@shared/agent-consultation';
import { linkSourceAttributes } from '@shared/link-open-intent';
import type { ConsultationStore } from '../../consultationStore';
import { AgentMessage } from '../AgentMessage';
import { PanelButton, StatusBadge } from '../PanelContent';
import { CloseIcon } from '../icons';
import { consultationTitle } from './ConsultationBar';

export function ConsultationInspectPanel({ row, store, onClose }: {
  row: ConsultationSnapshot;
  store: ConsultationStore;
  onClose: () => void;
}) {
  const [historyState, setHistoryState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const body = useRef<HTMLDivElement>(null);
  const followTail = useRef(true);
  const id = row.consultationId;
  const messages = store.messages(id);

  useEffect(() => {
    let current = true;
    void store.loadHistory(id).then(() => {
      if (current) setHistoryState('loaded');
    }).catch(() => {
      if (current) setHistoryState('failed');
    });
    return () => { current = false; };
  }, [id, store]);

  useLayoutEffect(() => {
    if (body.current && followTail.current) body.current.scrollTop = body.current.scrollHeight;
  });

  const title = consultationTitle(row);
  return (
    <aside className="agent-consultation-inspect" aria-label="Consultation transcript"
      {...linkSourceAttributes(row.projectId, row.ownerTabId)}>
      <header className="agent-consultation-header">
        <div className="agent-consultation-header-content">
          <strong className="agent-consultation-provider" title={title}>{title}</strong>
          <div className="agent-consultation-header-badges">
            <StatusBadge>Read-only consultant</StatusBadge>
            <StatusBadge role="status" tone={!row.hibernated && row.state === 'completed' ? 'success' : 'neutral'}>
              {row.hibernated ? 'Sleeping' : row.state}
            </StatusBadge>
          </div>
        </div>
        <PanelButton variant="icon" aria-label="Close consultation transcript" onClick={onClose}>
          <CloseIcon size={14} />
        </PanelButton>
      </header>
      <div className="agent-consultation-history" ref={body} tabIndex={0}
        onScroll={event => {
          const { scrollHeight, scrollTop, clientHeight } = event.currentTarget;
          followTail.current = scrollHeight - scrollTop - clientHeight < 2;
        }}>
        {historyState === 'failed' && <div role="status">Could not load consultation history.</div>}
        {!messages.length && historyState !== 'failed' && (
          <div role="status">{historyState === 'loading' ? 'Loading history…' : 'No messages yet.'}</div>
        )}
        {messages.map(message => <AgentMessage key={message.id} message={message} />)}
      </div>
      <footer>Read-only consultation</footer>
    </aside>
  );
}
