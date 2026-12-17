import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { findCodexApp, type AppRequest, type CodexApp, type CodexAppResult } from '../shared/codex-apps';
import { Icon } from './icons';

const endpoint = '/api/connections/codex-apps';

async function appRequest<T>(path: string, signal: AbortSignal, data?: unknown): Promise<T> {
  const response = await fetch(endpoint + path, {
    signal,
    ...(data !== undefined && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    }),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The app request could not complete.');
  return result;
}

export async function loadCodexApps(signal: AbortSignal) {
  return (await appRequest<{ apps: CodexApp[] }>('', signal)).apps;
}

type Task = { request: AppRequest; result?: CodexAppResult; error?: string; phase?: 'run' | 'approve' };
export function useCodexAppTask(roomId: string) {
  const [task, setTask] = useState<Task>();
  const active = useRef<AbortController | null>(null);
  const awaitingApproval = useRef<string | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const submit = useCallback((request: AppRequest, phase: 'run' | 'approve', parameters: object) => {
    if (active.current) throw new Error('A Codex app request is already running in this tab.');
    const controller = new AbortController();
    active.current = controller;
    setTask({ request, phase });
    void appRequest<CodexAppResult>(`/${phase}`, controller.signal, { roomId, ...parameters })
      .then(result => {
        if (controller.signal.aborted) return;
        awaitingApproval.current = result.status === 'review' ? result.approval.approvalId : null;
        setTask({ request, result });
      })
      .catch(error => {
        if (controller.signal.aborted) return;
        const message = error instanceof Error ? error.message : 'The app request failed.';
        setTask({ request, error: phase === 'approve' ? `${message} Check the app before repeating the action.` : message });
      })
      .finally(() => { if (active.current === controller) active.current = null; });
  }, [roomId]);
  const start = useCallback((request: AppRequest, accountRef?: string) => {
    if (awaitingApproval.current) throw new Error('Review or discard the pending app action first.');
    submit(request, 'run', { ...request, accountRef });
  }, [submit]);
  return {
    task, start,
    approve(request: AppRequest, approvalId: string) {
      if (awaitingApproval.current !== approvalId) return;
      submit(request, 'approve', { approvalId });
      awaitingApproval.current = null;
    },
    stop() {
      active.current?.abort();
      active.current = null;
      setTask(current => current && { request: current.request, error: 'App request stopped.' });
    },
    clear() {
      if (active.current) return;
      awaitingApproval.current = null;
      setTask(undefined);
    },
  };
}

export function CodexAppsPanel({ controller, close, manage }: {
  controller: ReturnType<typeof useCodexAppTask>;
  close: () => void;
  manage: () => void;
}) {
  const { task, start, approve, clear, stop } = controller;
  const [catalog, setCatalog] = useState<CodexApp[]>();
  const [catalogError, setCatalogError] = useState('');
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<{ request?: AppRequest; text: string }>();
  const [account, setAccount] = useState<{ request?: AppRequest; ref: string }>();
  const prompt = draft && draft.request === task?.request ? draft.text : task?.request.prompt ?? '';
  const accountRef = account && account.request === task?.request ? account.ref : '';
  const target = task?.result?.app ?? (catalog && findCodexApp(catalog, task?.request.app ?? selected));
  const accountOptions = task?.result?.status === 'choose_account' ? task.result.accounts : undefined;
  const review = task?.result?.status === 'review' ? task.result : undefined;
  const approval = review?.approval;

  useEffect(() => {
    const abort = new AbortController();
    void loadCodexApps(abort.signal).then(setCatalog).catch(error => {
      if (!abort.signal.aborted) setCatalogError(error.message);
    });
    return () => abort.abort();
  }, []);

  function send(event: FormEvent) {
    event.preventDefault();
    const app = target?.id ?? selected;
    const message = accountOptions ? task?.request.prompt : prompt.trim();
    if (!app || !message) return;
    start({ app, prompt: message }, accountRef || undefined);
  }

  return (
    <section className="popover connections-panel overlay" aria-label="Codex apps">
      <header className="connections-heading">
        <h2>Codex Apps · Plugins</h2>
        <button type="button" aria-label="Close Codex apps" onClick={close}><Icon name="close" size={16}/></button>
      </header>
      {catalog && <p>{catalog.length ? `${catalog.length} available through your Codex sign-in` : 'Connect an app in Codex to use it here.'}</p>}
      <p>Discover connected plugins here. Open Codex from the Add menu for workspace files and conversations.</p>
      {!catalog && !catalogError && <p role="status">Loading Codex apps…</p>}
      {catalogError && <p role="alert">{catalogError}</p>}
      {catalog && catalog.length > 0 && (
        <form className="connection-section connection-form" onSubmit={send}>
          <label>
            App
            <select aria-label="Codex app" value={target?.id ?? selected} disabled={!!task?.phase || !!approval} onChange={event => {
              setSelected(event.target.value);
              setAccount(undefined);
              setDraft(undefined);
              clear();
            }}>
              <option value="">Choose a Codex app</option>
              {catalog.map(app => <option key={app.id} value={app.id}>{app.name}</option>)}
            </select>
          </label>
          {accountOptions ? (
            <label>
              Account
              <select aria-label="App account" value={accountRef} onChange={event => setAccount({ request: task?.request, ref: event.target.value })}>
                <option value="">Choose an account</option>
                {accountOptions.map(account => <option key={account.accountRef} value={account.accountRef}>{account.label}</option>)}
              </select>
            </label>
          ) : (
            <label>
              What should the app do?
              <textarea value={prompt} onChange={event => setDraft({ request: task?.request, text: event.target.value })}
                placeholder="Search issues, find a document, draft a message…" rows={3} maxLength={3000} disabled={!!task?.phase || !!approval}/>
            </label>
          )}
          <div className="connection-actions">
            <button type="submit" className="connection-primary" disabled={!!task?.phase || !!approval || !(target || selected) || (accountOptions ? !accountRef : !prompt.trim())}>
              {accountOptions ? 'Use account and run request' : 'Run app request'}
            </button>
            {task?.phase === 'run' && <button type="button" onClick={stop}>Stop request</button>}
          </div>
        </form>
      )}
      {task?.phase && <p role="status">{task.phase === 'approve' ? 'Running the approved action…' : `Asking ${target?.name ?? task.request.app}…`}</p>}
      {task?.error && <p role="alert">{task.error}</p>}
      {approval && review && task && (
        <section className="connection-section" aria-label="Review app action">
          <h3>Review app action</h3>
          <p>{review.summary}</p>
          <strong>{approval.action}</strong>
          {approval.account && <p>Account {approval.account}</p>}
          <pre className="app-output">{JSON.stringify(approval.parameters, null, 2)}</pre>
          <div className="connection-actions">
            <button type="button" className="connection-primary" onClick={() => approve(task.request, approval.approvalId)}>
              Approve app action
            </button>
            <button type="button" onClick={() => { setSelected(review.app.id); clear(); }}>Discard action</button>
          </div>
        </section>
      )}
      {task?.result?.status === 'complete' && (
        <section className="connection-section" aria-label="App result">
          <h3>{task.result.app.name}</h3>
          <p className="app-output">{task.result.summary}</p>
        </section>
      )}
      <button type="button" onClick={manage}>Manage connected apps</button>
    </section>
  );
}
