import { combineDraft, initialDraft as initial } from './requests/combine-draft';
import { NewThread } from './threads/thread-lifecycle';
import { switchThreadHost,openThreadWidget, readCitation, type CitationRequest } from './threads/thread-source';
import { turnRefs } from '../shared/thread-feed';
import { useEffect, useRef, useState } from 'react';
import { TLDOCUMENT_ID, type Editor } from 'tldraw';
import { readTranscriptWindow } from '../shared/transcript';
import { codexThreadLink, exactThreadId, FEATURE_REQUEST_LIMIT, type CodexHost } from '../shared/feature-request';
import type { ThreadEntry, WorkspaceReply } from '../shared/codex-workspace';
import { addToCanvas, webText, workspacePost, type StartWorkspace } from './workspace-actions';
import { captureAppView, encodeCapture } from './tldraw/app-capture';
import type { useFeatureRequests } from './requests/use-feature-requests';
import { Icon } from './icons';
import './codex-workspace.css';

type Props = {
  roomId: string;
  editor: Editor | null;
  start: StartWorkspace;
  close: () => void;
  drafts: ReturnType<typeof useFeatureRequests>;
};
const label = (host: CodexHost) => (host === 'mini' ? 'Mac Mini' : 'MacBook');

const addNote = (text: string, heading: string, note: string) =>
  text.includes(heading) ? text.replace(heading, () => heading + '\n' + note) : text + '\n\n' + note;
export function CodexWorkspace({ roomId, editor, start, close, drafts }: Props) {
  const [tab, setTab] = useState<'threads' | 'files' | 'draft' | 'web'>(start.tab);
  const [host, setHost] = useState<CodexHost>('macbook');
  const [project, setProject] = useState(0);
  const [query, setQuery] = useState(start.tab === 'threads' ? start.query || '' : '');
  const [web, setWeb] = useState(start.tab === 'web' ? start.query || '' : '');
  const [answer, setAnswer] = useState<WorkspaceReply>();
  const [threads, setThreads] = useState<WorkspaceReply>();
  const [opened, setOpened] = useState<WorkspaceReply>();
  const [folder, setFolder] = useState(''),
    [files, setFiles] = useState<WorkspaceReply>();
  const [file, setFile] = useState(''),
    [root, setRoot] = useState(0);
  const [notice, setNotice] = useState(''),
    [busy, setBusy] = useState('');
  const [draft, setDraft] = useState(initial),
    [shot, setShot] = useState<string>();
  const [target, setTarget] = useState<ThreadEntry>();
  const [reply, setReply] = useState(''),
    [approval, setApproval] = useState<string>();
  const turnKey = useRef(crypto.randomUUID());
  const thread = opened?.thread;
  const started = useRef(false);
  const scope = (tab === 'files' ? files : (opened ?? threads))?.roots;
  const run = async (title: string, fn: () => Promise<void>) => {
    if (busy) return;
    setBusy(title);
    setNotice('');
    try {
      await fn();
    } catch (cause) {
      setNotice(cause instanceof Error ? cause.message : 'The action could not be confirmed.');
    } finally {
      setBusy('');
    }
  };
  const share = (text: string, source: string, image?: string) =>
    run('Adding to the canvas…', async () => {
      await addToCanvas(editor, text, source, image);
      setNotice('Added to the shared canvas.');
    });
  const request = (cmd: object) => workspacePost(roomId, cmd);
  const lifecycle=(cmd:object,from?:ThreadEntry)=>run(from?'Checking both histories…':'Starting Codex thread…',async()=>{
    const page=editor?.getCurrentPageId();
    const r=await request(cmd);
    setNotice(r.message);
    if(r.status!=='verified'||!r.thread)return;
    if(from){
      if(page!==editor?.getCurrentPageId())throw Error('The page changed. Move cancelled.');
      switchThreadHost(editor,{host:from.host,threadId:from.id},r.thread);
      if(target?.id===from.id && target.host===from.host)setTarget(undefined);
    }
    setHost(r.thread.host);setQuery('');setThreads(undefined);setOpened(r);
    setProject(Math.max(0,r.roots?.indexOf(r.thread.cwd)??0));
    setApproval('');setReply('');
  });
  const loadThread = (id: string, where?: CodexHost, cursor?: string) =>
    run('Checking Codex…', async () => {
      if (!cursor) {
        setOpened(undefined);
        setThreads(undefined);
        setReply('');
        setApproval(undefined);
      }
      const r = await request({ action: 'open', threadId: id, host: where, cursor });
      if (r.thread?.id === id && (!where || r.thread.host === where)) {
        if (r.thread.host !== host) {
          setFiles(undefined);
          setRoot(0);
          setFolder('');
        }
        setProject(Math.max(0, r.roots?.indexOf(r.thread.cwd) ?? 0));
        setHost(r.thread.host);
        setOpened({ ...r, history: [...(r.history ?? []), ...(cursor ? (opened?.history ?? []) : [])] });
      } else setNotice(r.message);
    });
  const search = (q: string, where = host, cursor?: string, index = project) => {
    const id = exactThreadId(q);
    if (id) return loadThread(id);
    if (/codex:\/|^[\da-f]{8}-/i.test(q.trim())) {
      setNotice('Paste one complete Codex thread link or ID.');
      return;
    }
    return run('Searching ' + label(where) + '…', async () => {
      setOpened(undefined);
      setReply('');
      setApproval(undefined);
      if (!cursor) setThreads(undefined);
      const r = await request({ action: 'list', query: q, host: where, cursor, root: index });
      setThreads({ ...r, rows: [...(cursor ? (threads?.rows ?? []) : []), ...(r.rows ?? [])] });
    });
  };
  const browse = (path = '', index = root, where = host) =>
    run('Checking project files…', async () => {
      const r = await request({ action: 'file', root: index, host: where, path });
      setRoot(index);
      setFiles(r);
      setFolder(r.file ? path.split('/').slice(0, -1).join('/') : path);
      setFile(path);
      setTab('files');
    });
  const research = (q: string) =>
    run('Checking public sources…', async () => {
      setAnswer(undefined);
      setAnswer(await request({ action: 'research', query: q }));
    });
  const cite = (source: CitationRequest) =>
    run('Checking the linked turn…', async () => {
      const c = await readCitation(roomId, editor, source);
      setTarget((prev) => prev ?? c.thread);
      setHost(c.thread.host);
      setDraft((prev) => {
        if (prev.includes(c.source)) return prev;
        const cited = addNote(prev, 'Sources', c.source);
        const withPrompt = addNote(cited, 'Requested changes', c.prompt);
        return addNote(withPrompt, 'Observations', c.text);
      });
      setNotice('Verified the linked turn. Review the excerpts before sharing. Nothing sent.');
      setTab('draft');
    });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (start.citation) {
      setTab('draft');
      void cite(start.citation);
      return;
    }
    if (start.tab === 'web') {
      setAnswer(start.result);
      return;
    }
    void search(query);
  }, []);
  const excerpt = (s: string) => {
    if (!thread || opened?.status !== 'verified') return;
    const link = codexThreadLink(thread.id);
    setDraft((current) => {
      const sourced = current.includes(link) ? current : addNote(current, 'Sources', thread.title + '\n' + link);
      return s ? addNote(sourced, 'Observations', s) : sourced;
    });
    setTarget((prev) => prev ?? thread);
    setTab('draft');
  };
  const discussion = () => {
    const doc = editor?.store.get(TLDOCUMENT_ID);
    return readTranscriptWindow(doc ? [doc] : [])
      .entries.filter((e) => e.role === 'user')
      .slice(-4)
      .map((e) => e.text.trim())
      .filter(Boolean);
  };
  const selection = () =>
    editor
      ?.getSelectedShapes()
      .map((s) => editor.getShapeUtil(s).getText(s)?.trim())
      .filter((line): line is string => !!line) ?? [];
  const combine = () => {
    if (!thread || opened?.status !== 'verified') return;
    const messages = opened.history?.filter((m) => m.text && m.role !== 'asset').slice(-2) ?? [];
    const notes = [...selection(), ...discussion(), ...messages.map((m) => m.text)];
    const link = codexThreadLink(thread.id);
    setDraft((previous) => {
      const sourced = previous.includes(link) ? previous : addNote(previous, 'Sources', thread.title + '\n' + link);
      return combineDraft(sourced, notes);
    });
    setTarget((prev) => prev ?? thread);
    setTab('draft');
    setNotice(
      'Combined selection, up to four room comments and two recent verified messages. Review the wording before sharing.',
    );
  };
  const write = () =>
    run('Queueing for review…', async () => {
      if (!target) throw Error('Which Codex thread should receive this draft?');
      const result = await drafts.file(
        { mode: 'queue', scope: 'viewport', text: draft, route: codexThreadLink(target.id) },
        undefined,
        null,
        { host: target.host, preview: shot },
      );
      if (result && 'message' in result) setNotice(String(result.message));
    });
  const send = () =>
    run('Checking delivery…', async () => {
      if (!thread || thread.id !== approval || !reply.trim()) return;
      setApproval(undefined);
      const r = await request({
        action: 'continue',
        threadId: thread.id,
        host: thread.host,
        model: thread.model,
        cwd: thread.cwd,
        text: reply,
        approved: true,
        requestId: turnKey.current,
      });
      setNotice(r.message + (r.turnId ? ' · ' + r.turnId : ''));
      if (r.status === 'delivered' || r.status === 'accepted') {
        setReply('');
        turnKey.current = crypto.randomUUID();
      }
    });
  const hostPicker = (
    <select
      aria-label="Codex host"
      value={host}
      disabled={!!busy}
      onChange={(e) => {
        const next = e.target.value as CodexHost;
        setHost(next);
        setProject(0);
        setOpened(undefined);
        setFiles(undefined);
        setThreads(undefined);
        setRoot(0);
        setFolder('');
        setQuery('');
        if (tab === 'files') void browse('', 0, next);
        else void search('', next, undefined, 0);
      }}
    >
      <option value="macbook">MacBook</option>
      <option value="mini">Mac Mini</option>
    </select>
  );
  return (
    <aside
      className="popover overlay codex-desk"
      data-private="true"
      aria-label="Private workspace"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <header>
        <h2>{tab === 'web' ? 'Public web' : tab === 'draft' ? 'Review draft' : 'Codex'}</h2>
        <small>Private view</small>
        <button type="button" onClick={close} aria-label="Close workspace">
          <Icon name="close" size={17} />
        </button>
      </header>
      <nav>
        {(['threads', 'files', 'draft', 'web'] as const).map((item) => (
          <button
            key={item}
            disabled={!!busy}
            aria-pressed={tab === item}
            onClick={() => {
              setTab(item);
              setNotice('');
              if (item === 'files' && !files) void browse();
              if (item === 'threads' && !threads && !opened) void search('');
            }}
          >
            {item === 'draft' && draft !== initial ? 'Draft •' : item[0].toUpperCase() + item.slice(1)}
          </button>
        ))}
      </nav>
      {busy || notice ? <div role="status">{busy || notice}</div> : null}
      <fieldset disabled={!!busy}>
        {tab === 'threads' && (
          <>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void search(query);
              }}
            >
              {hostPicker}
              <input
                type="search"
                aria-label="Search Codex threads"
                placeholder="Title, ID or Codex link"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <button>Find</button>
            </form>
            <NewThread roomId={roomId} onStart={cmd=>void lifecycle(cmd)}/>
            {threads && <small>{threads.message}</small>}
            {threads?.roots && threads.roots.length > 1 && (
              <select
                aria-label="Thread workspace"
                value={project}
                onChange={(e) => {
                  const index = Number(e.target.value);
                  setProject(index);
                  void search(query, host, undefined, index);
                }}
              >
                {threads.roots.map((path, i) => (
                  <option key={path} value={i}>
                    {i ? 'PRESENT' : 'Native preview'}
                  </option>
                ))}
              </select>
            )}
            {threads?.roots && <small>{threads.roots[project]}</small>}
            {threads?.rows?.map((row) => (
              <button className="desk-row" key={row.id} onClick={() => void loadThread(row.id, row.host)}>
                <strong>{row.title}</strong>
                <small>
                  {row.busy ? 'Active · ' : ''}
                  {row.id}
                </small>
              </button>
            ))}
            {threads?.cursor && <button onClick={() => void search(query, host, threads.cursor)}>More threads</button>}
            {thread && opened && (
              <>
                <section className="desk-target">
                  <small>
                    {label(thread.host)} · {thread.projectName??(thread.projectId===null?'No project':thread.projectId??'Project unknown')}
                  </small>
                  <strong>{thread.title}</strong>
                  <small>{thread.cwd}</small>
                  <a href={codexThreadLink(thread.id)}>{codexThreadLink(thread.id)}</a>
                  <div>
                    <button
                      className="primary"
                      disabled={opened.status !== 'verified'}
                      onClick={() =>
                        void run('Opening thread…', async () => {
                          openThreadWidget(editor, thread);
                          close();
                        })
                      }
                    >
                      Open on canvas
                    </button>
                    <button onClick={() => void loadThread(thread.id, thread.host)}>Refresh history</button>
                    <button disabled={opened.status!=='verified'} onClick={()=>void lifecycle({action:'move',host:thread.host,threadId:thread.id,to:thread.host==='mini'?'macbook':'mini'},thread)}>
                      Move to {thread.host==='mini'?'MacBook':'Mac Mini'}
                    </button>
                    <button
                      onClick={() => {
                        setTarget(thread);
                        excerpt('');
                      }}
                      disabled={opened.status !== 'verified'}
                    >
                      Draft follow-up
                    </button>
                    <button disabled={opened.status !== 'verified'} onClick={combine}>
                      Combine with board
                    </button>
                  </div>
                </section>
                {opened.cursor && (
                  <button onClick={() => void loadThread(thread.id, thread.host, opened.cursor)}>Earlier messages</button>
                )}
                {opened.history?.map((m, i) => (
                  <article key={m.turn + m.id + i}>
                    <small>
                      {m.role === 'user'
                        ? 'You'
                        : m.role === 'forwarded'
                          ? 'Via Codex'
                          : m.role === 'assistant'
                            ? 'Codex'
                            : 'Thread asset'}
                    </small>
                    {m.text && (
                      <>
                        <p>{m.text}</p>
                        <div>
                          <button onClick={() => excerpt(m.text)}>Use in draft</button>
                          <button onClick={() => void share(m.text, codexThreadLink(thread.id) + ' · ' + m.turn)}>
                            Add to canvas
                          </button>
                        </div>
                      </>
                    )}
                    {m.assets.map((a, j) => (
                      <div key={j}>
                        {a.kind === 'image' ? (
                          <>
                            <img alt={a.title} src={a.value} />
                            <button onClick={() => void share('', codexThreadLink(thread.id) + ' · ' + m.turn, a.value)}>
                              Add image to canvas
                            </button>
                          </>
                        ) : a.kind === 'link' ? (
                          <>
                            <a href={a.value} target="_blank" rel="noopener noreferrer">
                              {a.title}
                            </a>
                            <button onClick={() => void share(a.value!, codexThreadLink(thread.id))}>Add link</button>
                          </>
                        ) : a.kind === 'file' && scope?.includes(thread.cwd) ? (
                          <button onClick={() => void browse(a.value, scope.indexOf(thread.cwd), thread.host)}>
                            Preview {a.title}
                          </button>
                        ) : (
                          <small>{a.title} · Original in Codex</small>
                        )}
                      </div>
                    ))}
                  </article>
                ))}
                {opened.status === 'verified' && (
                  <section>
                    <strong>Continue in Codex</strong>
                    <small>Conversation only · {thread.model || 'Original model unavailable'}</small>
                    <textarea
                      aria-label="Reply to Codex"
                      value={reply}
                      maxLength={8000}
                      placeholder="Write a reply…"
                      onChange={(e) => {
                        setReply(e.target.value);
                        setApproval(undefined);
                        turnKey.current = crypto.randomUUID();
                      }}
                    />
                    {approval === thread.id ? (
                      <>
                        <small>
                          Send to {thread.title} · {label(thread.host)} · {thread.id}
                        </small>
                        <div>
                          <button onClick={() => setApproval(undefined)}>Cancel</button>
                          <button className="primary" onClick={() => void send()}>
                            Send to this thread
                          </button>
                        </div>
                      </>
                    ) : (
                      <button
                        disabled={!reply.trim() || !thread.model || thread.busy}
                        onClick={() => setApproval(thread.id)}
                      >
                        {thread.busy ? 'Thread active · refresh when idle' : 'Review reply'}
                      </button>
                    )}
                  </section>
                )}
              </>
            )}
          </>
        )}
        {tab === 'files' && (
          <>
            <div>
              {hostPicker}
              {scope && scope.length > 1 && (
                <select aria-label="Project folder" value={root} onChange={(e) => void browse('', Number(e.target.value))}>
                  {scope.map((s, i) => (
                    <option value={i} key={s}>
                      {i ? 'PRESENT' : 'Native preview'}
                    </option>
                  ))}
                </select>
              )}
            </div>
            <small>
              {scope?.[root]}
              {folder && '/' + folder}
            </small>
            <small>{files?.message}</small>
            {(folder || files?.file) && (
              <button onClick={() => void browse(files?.file ? folder : folder.split('/').slice(0, -1).join('/'))}>
                ↑ Parent folder
              </button>
            )}
            {files?.files?.map((path) => (
              <button className="desk-row" key={path} onClick={() => void browse(path.replace(/\/$/, ''))}>
                {path.slice(folder ? folder.length + 1 : 0)}
              </button>
            ))}
            {files?.file && files.file.value && (
              <article>
                <strong>{files.file.title}</strong>
                {files.file.kind === 'image' ? (
                  <img src={files.file.value} alt={files.file.title} />
                ) : (
                  <p>{files.file.value}</p>
                )}
                <button
                  onClick={() =>
                    void share(
                      files.file!.kind === 'file' ? files.file!.value! : '',
                      label(host) + ' · ' + scope?.[root] + '/' + file,
                      files.file!.kind === 'image' ? files.file!.value : undefined,
                    )
                  }
                >
                  Add to shared canvas
                </button>
              </article>
            )}
            <small>README, docs, public media, exports and artifacts only. Other files stay in Codex.</small>
          </>
        )}
        {tab === 'draft' && (
          <>
            {target ? (
              <section className="desk-target">
                <small>Verified destination · {label(target.host)}</small>
                <strong>{target.title}</strong>
                <a href={codexThreadLink(target.id)}>{codexThreadLink(target.id)}</a>
              </section>
            ) : (
              <small>Open a verified thread and choose Draft follow-up to set the destination.</small>
            )}
            <div>
              <button
                onClick={() => {
                  const prompt = editor?.getOnlySelectedShape();
                  if (prompt && turnRefs(prompt.meta.presentCodexTurns).length) {
                    void cite({ promptId: prompt.id });
                    return;
                  }
                  const selected = selection().join('\n');
                  if (selected) setDraft(addNote(draft, 'Observations', selected));
                  else setNotice('Select canvas text first.');
                }}
              >
                Use selection
              </button>
              <button
                onClick={() => {
                  const lines = discussion().join('\n');
                  if (lines) setDraft(addNote(draft, 'Observations', lines));
                  else setNotice('No saved room discussion yet.');
                }}
              >
                Use recent discussion
              </button>
            </div>
            <textarea
              className="desk-draft"
              aria-label="Follow-up draft"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <small>
              {draft.length} / {FEATURE_REQUEST_LIMIT} · Private until added or queued on the shared board
            </small>
            {shot && <img src={shot} alt="Screenshot preview" />}
            <div>
              <button
                onClick={() =>
                  void run('Preparing screenshot…', async () => {
                    if (shot) setShot(undefined);
                    else if (editor) setShot(encodeCapture(await captureAppView(editor)));
                  })
                }
              >
                {shot ? 'Remove screenshot' : 'Preview screenshot'}
              </button>
              <button
                onClick={() =>
                  void run('Copying…', async () => {
                    await navigator.clipboard.writeText(draft);
                    setNotice('Full draft copied.');
                  })
                }
              >
                Copy full text
              </button>
              <button disabled={!draft.trim() || draft === initial} onClick={() => void share(draft, '')}>
                Add text to canvas
              </button>
            </div>
            <button
              className="primary"
              disabled={!target || !draft.trim() || draft.length > FEATURE_REQUEST_LIMIT || draft === initial}
              onClick={() => void write()}
            >
              Queue for review
            </button>
            <small>Queueing saves this draft on the board. Sending requires separate approval.</small>
          </>
        )}
        {tab === 'web' && (
          <>
            <small>Only your public question is sent to search. Omit private room details.</small>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                void research(web);
              }}
            >
              <input
                aria-label="Public question"
                placeholder="Search public sources"
                value={web}
                maxLength={500}
                onChange={(e) => setWeb(e.target.value)}
              />
              <button className="primary" disabled={web.trim().length < 3}>
                Search
              </button>
            </form>
            {answer && (
              <article>
                <strong>{answer.message}</strong>
                {answer.status === 'sourced' && (
                  <>
                    <p>{answer.summary}</p>
                    {answer.sources?.map((s) => (
                      <a key={s.id} href={s.url} target="_blank" rel="noopener noreferrer">
                        [{s.id}] {s.title}
                      </a>
                    ))}
                    <button onClick={() => void share(webText(answer), 'Public web research')}>
                      Add findings to canvas
                    </button>
                  </>
                )}
              </article>
            )}
          </>
        )}
      </fieldset>
    </aside>
  );
}
