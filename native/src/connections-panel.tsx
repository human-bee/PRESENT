import { useEffect, useState, type FormEvent } from 'react';
import type { ConnectionSettings, DiscoveredMcpTool } from '../shared/connections';
import { Icon } from './icons';
import { CodexLinearSettings } from './codex-linear-panel';

const endpoint = '/api/connections';

async function connectionRequest<T>(path: string, method = 'GET', body?: unknown, signal?: AbortSignal) {
  const response = await fetch(endpoint + path, {
    method,
    signal,
    ...(body !== undefined && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The connection request failed.');
  return result as T;
}

export function ConnectionsPanel({
  roomId,
  close,
  openLinear,
  openCodexApps,
}: {
  roomId: string;
  close: () => void;
  openLinear: () => void;
  openCodexApps: () => void;
}) {
  const [settings, setSettings] = useState<ConnectionSettings>();
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState('');
  const [linearKey, setLinearKey] = useState('');
  const [title, setTitle] = useState('');
  const [url, setUrl] = useState('');
  const [token, setToken] = useState('');
  const [tools, setTools] = useState<DiscoveredMcpTool[]>();
  const [selected, setSelected] = useState<string[]>([]);
  const hasView = tools?.some((tool) => tool.hasView && selected.includes(tool.name));

  useEffect(() => {
    const controller = new AbortController();
    void connectionRequest<ConnectionSettings>('', 'GET', undefined, controller.signal)
      .then(setSettings)
      .catch((error) => {
        if (!controller.signal.aborted) setError(error.message);
      });
    return () => controller.abort();
  }, []);

  async function run(label: string, action: () => Promise<void>) {
    if (working) return;
    setWorking(label);
    setError('');
    setNotice('');
    try {
      await action();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Try the connection again.');
    } finally {
      setWorking('');
    }
  }

  function invalidateTools() {
    setTools(undefined);
    setSelected([]);
  }

  function connectLinear(event: FormEvent) {
    event.preventDefault();
    const key = linearKey.trim();
    if (!key) return;
    void run('Checking Linear…', async () => {
      setSettings(await connectionRequest<ConnectionSettings>('/linear', 'PUT', { token: key }));
      setLinearKey('');
      setNotice('Linear is ready for Standup profile lookup.');
    });
  }

  function discover(event: FormEvent) {
    event.preventDefault();
    const candidate = {
      title: title.trim(),
      endpoint: url.trim(),
      ...(token.trim() && { token: token.trim() }),
    };
    void run('Discovering tools…', async () => {
      invalidateTools();
      const result = await connectionRequest<{ tools: DiscoveredMcpTool[] }>(
        '/mcp/discover',
        'POST',
        candidate,
      );
      setTools(result.tools);
    });
  }

  function connectApp() {
    const candidate = {
      title: title.trim(),
      endpoint: url.trim(),
      ...(token.trim() && { token: token.trim() }),
    };
    void run('Checking the selected tools…', async () => {
      setSettings(
        await connectionRequest<ConnectionSettings>('/mcp', 'PUT', { ...candidate, tools: selected }),
      );
      setTitle('');
      setUrl('');
      setToken('');
      invalidateTools();
      setNotice('The app is available under Add to room → Connected app.');
    });
  }

  return (
    <section className="popover connections-panel overlay" aria-label="Connected apps">
      <header className="connections-heading">
        <h2>Connected apps</h2>
        <button type="button" onClick={close} aria-label="Close connected apps">
          <Icon name="close" size={16} />
        </button>
      </header>
      <section className="connection-section">
        <button type="button" className="connection-primary" onClick={openCodexApps}>Codex Apps · Plugin discovery</button>
      </section>
      {!settings && !error && <p role="status">Loading connections…</p>}
      {settings && (
        <>
          <section className="connection-section" aria-label="Linear">
            <h3>Linear</h3>
            <CodexLinearSettings roomId={roomId} openLookup={openLinear} />
            <details className="connection-add">
              <summary>Standup profile lookup</summary>
              <p>
                {settings.linear === 'disconnected'
                  ? 'Connect a read-only key for Standup profile lookup.'
                  : 'Read-only profile lookup is available from Standup → Connect my work.'}
              </p>
              {settings.linear === 'server' ? (
                <small>Managed by the preview server.</small>
              ) : (
                <>
                  <form className="connection-form" onSubmit={connectLinear}>
                    <label>
                      Read-only Linear API key
                      <input
                        value={linearKey}
                        type="password"
                        autoComplete="off"
                        required
                        maxLength={8000}
                        onChange={(event) => setLinearKey(event.target.value)}
                        disabled={!!working}
                      />
                    </label>
                    <div className="connection-actions">
                      <a
                        href="https://linear.app/settings/api"
                        target="_blank"
                        rel="noopener noreferrer"
                      >
                        Get a Linear key
                      </a>
                      <button
                        type="submit"
                        className="connection-primary"
                        disabled={!linearKey.trim() || !!working}
                      >
                        {settings.linear === 'settings' ? 'Replace Linear key' : 'Connect Linear'}
                      </button>
                    </div>
                  </form>
                  {settings.linear === 'settings' && (
                    <button
                      type="button"
                      disabled={!!working}
                      onClick={() =>
                        void run('Disconnecting Linear…', async () => {
                          setSettings(await connectionRequest<ConnectionSettings>('/linear', 'DELETE'));
                          setLinearKey('');
                          setNotice('Linear disconnected.');
                        })
                      }
                    >
                      Disconnect Linear
                    </button>
                  )}
                </>
              )}
            </details>
          </section>
          <section className="connection-section" aria-label="Canvas MCP Apps">
            <h3>MCP Apps</h3>
            {settings.mcp.length > 0 && (
              <ul className="connection-app-list">
                {settings.mcp.map((app) => (
                  <li key={app.id}>
                    <div>
                      <strong>{app.title}</strong>
                      <small>{app.tools.join(', ')}</small>
                    </div>
                    {app.source === 'settings' ? (
                      <button
                        type="button"
                        aria-label={`Disconnect ${app.title}`}
                        disabled={!!working}
                        onClick={() =>
                          void run('Disconnecting app…', async () => {
                            setSettings(
                              await connectionRequest<ConnectionSettings>(
                                `/mcp?id=${encodeURIComponent(app.id)}`,
                                'DELETE',
                              ),
                            );
                            setNotice(`${app.title} disconnected.`);
                          })
                        }
                      >
                        Disconnect
                      </button>
                    ) : (
                      <small>Server managed</small>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <details className="connection-add">
              <summary>Connect a custom MCP App</summary>
              <p>Use a public HTTPS MCP endpoint. Select the tools this app may use on your canvas.</p>
              <form className="connection-form" onSubmit={discover}>
                <label>
                  App name{' '}
                  <input
                    value={title}
                    required
                    maxLength={100}
                    disabled={!!working}
                    onChange={(event) => {
                      setTitle(event.target.value);
                      invalidateTools();
                    }}
                  />
                </label>
                <label>
                  MCP endpoint{' '}
                  <input
                    type="url"
                    value={url}
                    placeholder="https://example.com/mcp"
                    required
                    maxLength={2048}
                    disabled={!!working}
                    onChange={(event) => {
                      setUrl(event.target.value);
                      invalidateTools();
                    }}
                  />
                </label>
                <label>
                  Bearer token (optional){' '}
                  <input
                    type="password"
                    autoComplete="off"
                    maxLength={8000}
                    value={token}
                    disabled={!!working}
                    onChange={(event) => {
                      setToken(event.target.value);
                      invalidateTools();
                    }}
                  />
                </label>
                <button type="submit" disabled={!!working}>
                  Discover tools
                </button>
              </form>
              {tools &&
                (tools.some((tool) => tool.hasView) ? (
                  <>
                    <fieldset className="connection-tools">
                      <legend>Allow these tools</legend>
                      {tools.map((tool) => (
                        <label key={tool.name}>
                          <input
                            type="checkbox"
                            checked={selected.includes(tool.name)}
                            disabled={
                              !!working || (selected.length >= 30 && !selected.includes(tool.name))
                            }
                            onChange={(event) =>
                              setSelected((values) =>
                                event.target.checked
                                  ? [...values, tool.name]
                                  : values.filter((name) => name !== tool.name),
                              )
                            }
                          />
                          <span>
                            {tool.title || tool.name}
                            {tool.hasView && <small>Canvas view</small>}
                          </span>
                        </label>
                      ))}
                    </fieldset>
                    <button
                      className="connection-primary"
                      type="button"
                      disabled={!!working || !hasView}
                      onClick={connectApp}
                    >
                      Connect MCP App
                    </button>
                  </>
                ) : (
                  <p>
                    This server advertises 0 canvas views. A custom widget can give its data a place on
                    the canvas.
                  </p>
                ))}
            </details>
          </section>
        </>
      )}
      {(working || notice) && <p role="status">{working || notice}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
