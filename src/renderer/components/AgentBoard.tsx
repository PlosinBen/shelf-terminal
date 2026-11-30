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
      <div className="agent-board-controls">
        <select className="settings-select" aria-label="Message scope" value={scope} onChange={event => {
          setScope(event.target.value === BOARD_SCOPE.APP ? BOARD_SCOPE.APP : BOARD_SCOPE.PROJECT);
          setMessages(null);
          setSelected(null);
        }}>
          <option value={BOARD_SCOPE.PROJECT}>Project</option>
          <option value={BOARD_SCOPE.APP}>App</option>
        </select>
        <button className="secondary-action" type="button" onClick={() => refresh(n => n + 1)}>Refresh</button>
      </div>
      <form className="agent-board-controls" onSubmit={event => { event.preventDefault(); setSelected(lookup.trim()); }}>
        <input className="settings-input" aria-label="Message ID" value={lookup} onChange={event => setLookup(event.target.value)} />
        <button className="secondary-action" type="submit" disabled={!lookup.trim()}>Open ID</button>
      </form>
      {selected ? (
        <div className="agent-board-detail">
          <button className="secondary-action" type="button" onClick={() => setSelected(null)}>Back to messages</button>
          {detailError ? <p role="alert">{detailError}</p> : record?.id === selected ? (
            <>
              <h3>{record.title}</h3>
              <p><code>{record.id}</code> · {record.category} · {record.scope} · {new Date(record.createdAt).toLocaleString()}</p>
              <pre>{record.body}</pre>
            </>
          ) : <p>Loading message…</p>}
        </div>
      ) : listError ? <p role="alert">{listError}</p> : messages === null ? <p>Loading messages…</p> :
        messages.length === 0 ? <p>No messages.</p> : (
          <ul className="agent-board-list">
            {messages.map(message => (
              <li key={message.id}>
                <button className="secondary-action" type="button" onClick={() => setSelected(message.id)}>
                  <span>{message.title}</span>
                  <small>{message.id} · {message.category} · {new Date(message.createdAt).toLocaleString()}</small>
                </button>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}
