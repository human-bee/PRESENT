import { useEffect, useRef, useState, type FormEvent } from 'react';
import type {
  CodexLinearAccount,
  CodexLinearConnection,
  CodexLinearResult,
} from '../shared/codex-linear';
import { Icon } from './icons';

const api = '/api/connections/codex-linear';

async function request<T>(path: string, method = 'GET', data?: unknown, signal?: AbortSignal) {
  const response = await fetch(api + path, {
    method,
    signal,
    ...(data !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The Linear request failed.');
  return result as T;
}

function useLinearConnection(roomId: string) {
  const [connection, setConnection] = useState<CodexLinearConnection | null>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void request<{ connection: CodexLinearConnection | null }>(
      `?roomId=${encodeURIComponent(roomId)}`,
      'GET',
      undefined,
      controller.signal,
    )
      .then((result) => setConnection(result.connection))
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, [roomId]);
  return { connection, setConnection, error, setError };
}

export function CodexLinearSettings({ roomId, openLookup }: { roomId: string; openLookup: () => void }) {
  const { connection, setConnection, error, setError } = useLinearConnection(roomId);
  const [accounts, setAccounts] = useState<CodexLinearAccount[]>();
  const [selected, setSelected] = useState('');
  const [working, setWorking] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function run(label: string, action: (signal: AbortSignal) => Promise<void>) {
    if (active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setWorking(label);
    setError('');
    try {
      await action(controller.signal);
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : 'The Linear connection failed.');
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setWorking('');
    }
  }
  async function choose(event: FormEvent) {
    event.preventDefault();
    if (!selected) return;
    await run('Connecting workspace…', async (signal) => {
      const result = await request<{ connection: CodexLinearConnection }>(
        '',
        'PUT',
        { roomId, accountRef: selected },
        signal,
      );
      setConnection(result.connection);
      setAccounts(undefined);
    });
  }
  return (
    <div className="codex-linear-settings">
      <p>
        {connection === undefined
          ? 'Checking the room’s Linear workspace…'
          : connection
            ? `Codex workspace · ${connection.label}. Read-only issue lookups.`
            : 'Use a workspace already connected to Codex for read-only issue lookups.'}
      </p>
      <div className="connection-actions">
        {connection && (
          <button type="button" className="connection-primary" onClick={openLookup}>
            Look up Linear issues
          </button>
        )}
        <button
          type="button"
          disabled={!!working}
          onClick={() =>
            void run('Checking Codex workspaces…', async (signal) => {
              const result = await request<{ accounts: CodexLinearAccount[] }>(
                '/accounts',
                'POST',
                { roomId },
                signal,
              );
              setAccounts(result.accounts);
              setSelected(connection?.accountRef ?? '');
            })
          }
        >
          {connection ? 'Change Codex workspace' : 'Choose Codex workspace'}
        </button>
        {connection && (
          <button
            type="button"
            disabled={!!working}
            onClick={() =>
              void run('Disconnecting…', async (signal) => {
                await request(`?roomId=${encodeURIComponent(roomId)}`, 'DELETE', undefined, signal);
                setConnection(null);
                setSelected('');
                setAccounts(undefined);
              })
            }
          >
            Disconnect Codex Linear
          </button>
        )}
      </div>
      {accounts && (
        <form className="connection-form" onSubmit={(event) => void choose(event)}>
          <label>
            Codex Linear workspace
            <select
              disabled={!!working}
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              <option value="">Choose a workspace</option>
              {accounts.map((account) => (
                <option key={account.accountRef} value={account.accountRef}>
                  {account.label}
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="connection-primary" disabled={!!working || !selected}>
            Use workspace
          </button>
        </form>
      )}
      {working && <p role="status">{working}</p>}
      {error && <p role="alert">{error}</p>}
    </div>
  );
}

export function CodexLinearPanel({
  roomId,
  close,
  manage,
  onAdd,
  onBoard,
  refreshing,
}: {
  refreshing?: boolean;
  roomId: string;
  close: () => void;
  manage: () => void;
  onBoard: (result: CodexLinearResult) => Promise<void>;
  onAdd: (title: string, markdown: string) => boolean;
}) {
  const { connection, error, setError } = useLinearConnection(roomId);
  const active = useRef<AbortController | null>(null);
  const [query, setQuery] = useState('');
  const [working, setWorking] = useState(false);
  const [found, setFound] = useState<{ query: string; result: CodexLinearResult }>();
  const [added, setAdded] = useState(false);
  useEffect(() => () => active.current?.abort(), []);

  async function lookup(event: FormEvent) {
    event.preventDefault();
    const search = query.trim();
    if (!connection || !search || active.current) return;
    const controller = new AbortController();
    active.current = controller;
    setError('');
    setFound(undefined);
    setAdded(false);
    setWorking(true);
    try {
      const result = await request<CodexLinearResult>(
        '/lookup',
        'POST',
        { roomId, query: search },
        controller.signal,
      );
      if (!controller.signal.aborted) setFound({ query: search, result });
    } catch (error) {
      if (!controller.signal.aborted)
        setError(error instanceof Error ? error.message : 'Linear lookup failed.');
    } finally {
      active.current = null;
      if (!controller.signal.aborted) setWorking(false);
    }
  }

  function add() {
    if (!found?.result.items.length || added) return;
    const plain = (text: string) => text.replace(/\s+/g, ' ').replace(/[\\<>{}#*_[\]()|!`]/g, '\\$&');
    const rows = found.result.items.map(
      (issue) =>
        `- ${plain(issue.id)} · ${plain(issue.title)}${issue.status ? ` · ${plain(issue.status)}` : ''}${issue.url ? ` · ${issue.url}` : ''}`,
    );
    if (
      onAdd(
        'Linear issues',
        `# Linear issues\n\nWorkspace ${plain(found.result.account)}\n\n${rows.join('\n')}`,
      )
    )
      setAdded(true);
    else setError('Reconnect to the room before adding results to the canvas.');
  }
  return (
    <section className="popover connections-panel overlay" aria-label="Linear issue lookup">
      <header className="connections-heading">
        <h2>Linear issues</h2>
        <button type="button" aria-label="Close Linear lookup" onClick={close}>
          <Icon name="close" size={16} />
        </button>
      </header>
      {connection === undefined && !error && <p role="status">Checking the Linear connection…</p>}
      {connection === null && <p>Choose a Codex Linear workspace for this room.</p>}
      {connection && (
        <form className="connection-form" onSubmit={(event) => void lookup(event)}>
          <p>Workspace {connection.label}</p>
          <label>
            Linear issue ID or search
            <input
              type="search"
              placeholder="Issue ID or title"
              value={query}
              maxLength={160}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
          <button type="submit" className="connection-primary" disabled={!query.trim() || working}>
            {working ? 'Looking up…' : 'Look up issues'}
          </button>
        </form>
      )}
      {found && (
        <section className="connection-section" aria-label="Linear results">
          <h3>Results for {found.query}</h3>
          {found.result.items.length ? (
            <>
              <ul className="connection-app-list linear-issue-results">
                {found.result.items.map((issue) => (
                  <li key={issue.id}>
                    <div>
                      <strong>
                        {issue.id} · {issue.title}
                      </strong>
                      {issue.status && <small>{issue.status}</small>}
                    </div>
                    {issue.url && (
                      <a href={issue.url} target="_blank" rel="noopener noreferrer">
                        Open in Linear
                      </a>
                    )}
                  </li>
                ))}
              </ul>
              <button type="button" className="connection-primary" disabled={working || added} onClick={async () => {
                setWorking(true);
                try { await onBoard(found.result); setAdded(true); }
                catch (error) { setError(error instanceof Error ? error.message : 'Could not publish the issue board.'); }
                finally { setWorking(false); }
              }}>{refreshing ? 'Share updates on this board' : 'Add issue board to canvas'}</button>
              <button type="button" disabled={added || working} onClick={add}>
                {added ? 'Added to canvas' : 'Add results to canvas'}
              </button>
            </>
          ) : (
            <p>No matching issues.</p>
          )}
        </section>
      )}
      {error && <p role="alert">{error}</p>}
      <button type="button" onClick={manage}>
        Manage Linear connection
      </button>
    </section>
  );
}
