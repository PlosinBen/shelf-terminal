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
        <button className="notes-filter-tab" type="button" onClick={() => refresh(n => n + 1)}>Refresh</button>
        <input aria-label="Message ID" placeholder="Message ID" value={lookup} onChange={event => setLookup(event.target.value)} />
        <button className="notes-filter-tab" type="submit" disabled={!lookup.trim()}>Open ID</button>
      </form>
      {selected ? (
        <div className="agent-board-detail">
          <button className="notes-back" type="button" onClick={() => setSelected(null)}>Back to messages</button>
          {detailError ? <p role="alert">{detailError}</p> : record?.id === selected ? (
            <>
              <h3 className="agent-board-title">{record.title}</h3>
              <p className="notes-list-time">{record.id} · {record.category} · {record.scope} · {new Date(record.createdAt).toLocaleString()}</p>
              <div className="agent-board-message">{record.body}</div>
            </>
          ) : <p>Loading message…</p>}
        </div>
      ) : listError ? <p className="agent-board-status" role="alert">{listError}</p> : messages === null ? <p className="notes-empty">Loading messages…</p> :
        messages.length === 0 ? <p className="notes-empty">No messages.</p> : (
          <ul className="notes-list agent-board-list">
            {messages.map(message => (
              <li key={message.id}>
                <button className="notes-list-item" type="button" onClick={() => setSelected(message.id)}>
                  <span className="agent-board-title">{message.title}</span>
                  <span className="notes-list-time">{message.id} · {message.category} · {new Date(message.createdAt).toLocaleString()}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
