import { PanelButton, PanelEmptyState, PanelList, PanelListRow } from './PanelContent';
import { useEffect, useState } from 'react';
import { BOARD_SCOPE, type BoardRecord, type BoardSummary } from '@shared/agent-message-board';

export function AgentBoard({ projectId }: { projectId: string }) {
  const [scope, setScope] = useState<BoardRecord['scope']>(BOARD_SCOPE.PROJECT);
  const [messages, setMessages] = useState<BoardSummary[] | null>(null);
  const [lookup, setLookup] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [record, setRecord] = useState<BoardRecord | null>(null);
  const [listError, setListError] = useState('');
  const [detailError, setDetailError] = useState('');
  const [revision, refresh] = useState(0);

  useEffect(() => {
    let active = true;
    setMessages(null);
    setListError('');
    window.shelfApi.agentBoard.list(projectId, scope).then(
      rows => { if (active) setMessages(rows); },
      error => { if (active) setListError(String(error)); },
    );
    return () => { active = false; };
  }, [projectId, scope, revision]);

  useEffect(() => {
    let active = true;
    setRecord(null);
    setDetailError('');
    if (selected) {
      window.shelfApi.agentBoard.get(projectId, selected).then(
        row => { if (active) setRecord(row); },
        error => { if (active) setDetailError(String(error)); },
      );
    }
    return () => { active = false; };
  }, [projectId, selected, revision]);

  return (
    <section className="agent-board" aria-label="Agent message board">
      <form className="agent-board-controls" onSubmit={event => { event.preventDefault(); setSelected(lookup.trim()); }}>
        <select aria-label="Message scope" value={scope} onChange={event => {
          setScope(event.target.value === BOARD_SCOPE.APP ? BOARD_SCOPE.APP : BOARD_SCOPE.PROJECT);
          setMessages(null);
          setSelected(null);
        }}>
          <option value={BOARD_SCOPE.PROJECT}>Project</option>
          <option value={BOARD_SCOPE.APP}>App</option>
        </select>
        <PanelButton onClick={() => refresh(n => n + 1)}>Refresh</PanelButton>
        <input aria-label="Message ID" placeholder="Message ID" value={lookup} onChange={event => setLookup(event.target.value)} />
        <PanelButton type="submit" disabled={!lookup.trim()}>Open ID</PanelButton>
      </form>
      {selected ? (
        <div className="agent-board-detail">
          <PanelButton className="agent-board-back" onClick={() => setSelected(null)}>Back to messages</PanelButton>
          {detailError ? <p role="alert">{detailError}</p> : record?.id === selected ? (
            <>
              <h3 className="agent-board-title">{record.title}</h3>
              <p className="notes-list-time">{record.id} · {record.category} · {record.scope} · {new Date(record.createdAt).toLocaleString()}</p>
              <div className="agent-board-message">{record.body}</div>
            </>
          ) : <p>Loading message…</p>}
        </div>
      ) : listError ? <p className="agent-board-status" role="alert">{listError}</p> : messages === null ? <PanelEmptyState className="notes-empty">Loading messages…</PanelEmptyState> :
        messages.length === 0 ? <PanelEmptyState className="notes-empty">No messages.</PanelEmptyState> : (
          <PanelList>
            {messages.map(message => (
              <li key={message.id}>
                <PanelListRow
                  className="notes-list-item"
                  title={<span className="agent-board-title">{message.title}</span>}
                  subtitle={<span className="notes-list-time">{message.id} · {message.category} · {new Date(message.createdAt).toLocaleString()}</span>}
                  button={{ onClick: () => setSelected(message.id) }}
                />
              </li>
            ))}
          </PanelList>
        )}
    </section>
  );
}
