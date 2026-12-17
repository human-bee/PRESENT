import type { useThreadNavigation } from './thread-navigation';
import type { ThreadRef } from '../../shared/thread-feed';
import { resolvePreferences } from './thread-preferences';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import type { ThreadEntry, WorkspaceReply } from '../../shared/codex-workspace';
import { type ThreadControls, type ThreadOptions, turnOpen } from '../../shared/thread-controls';
import { codexThreadLink } from '../../shared/feature-request';
import { Icon } from '../icons';
import { workspacePost } from '../workspace-actions';
import { connectWidget, ViewerNotReady,type WidgetCommand } from './thread-commands';
import type { useThreadFeed } from './use-thread-feed';

export type Drawer = 'settings' | 'queue' | 'attachments' | 'search' | '';
type Mode = 'send' | 'steer' | 'queue' | 'hold';
type Props = {
  navigate: ReturnType<typeof useThreadNavigation>;
  target: ThreadRef;
  feed: ReturnType<typeof useThreadFeed>;
  roomId: string;
  id: string;
  page: string;
  drawer: Drawer;
  show: (d: Drawer) => void;
  latest: () => void;
};
const name = { send: 'Send', steer: 'Codex Steer', queue: 'Codex Queue', hold: 'Hold for review' };
const stale = 'The conversation changed. Review the latest turn.';
function Settings({
  controls,
  thread,
  save,
  busy,
  at,
}: {
  controls: ThreadControls;
  thread: ThreadEntry;
  save: (options: ThreadOptions) => void;
  busy: boolean;
  at?: number;
}) {
  const [options, adjust] = useState(controls.options);
  const selected = controls.models.find((m) => m.id === (options.model || thread.model));
  return (
    <div className="ct-options">
      <div className="ct-context">
        <a href={codexThreadLink(thread.id)} title={thread.id}>
          Open in Codex ↗
        </a>
        <span>
          {thread.host === 'mini' ? 'Mac Mini' : 'MacBook'} · {at ? new Date(at).toLocaleTimeString() : 'Checking'}
        </span>
      </div>
      <small>
        Saved thread · {thread.model ?? 'Model unavailable'}
        {thread.effort ? ' · ' + thread.effort : ''}
      </small>
      <label>
        Model
        <select
          value={options.model ?? ''}
          onChange={(e) => adjust({ access: options.access, model: e.target.value || undefined })}
        >
          <option value="">Follow thread</option>
          {options.model && !selected && <option value={options.model}>Unavailable · {options.model}</option>}
          {controls.models.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </select>
      </label>
      <label>
        Speed
        <select
          value={options.speed ?? ''}
          onChange={(e) => adjust({ ...options, speed: e.target.value || undefined })}
        >
          <option value="">Codex default</option>
          <option value="default">Standard</option>
          {selected?.speeds
            .filter((s) => s.id !== 'default')
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
        </select>
      </label>
      <label>
        Reasoning
        <select
          value={options.effort ?? ''}
          onChange={(e) => adjust({ ...options, effort: e.target.value || undefined })}
        >
          <option value="">Codex default</option>
          {selected?.efforts.map((e) => (
            <option key={e} value={e}>
              {e}
            </option>
          ))}
        </select>
      </label>
      <label>
        Permissions
        <select
          value={options.access}
          onChange={(e) => adjust({ ...options, access: e.target.value as ThreadOptions['access'] })}
        >
          <option value="read-only">Read only</option>
          <option value="workspace-write">Workspace write</option>
        </select>
      </label>
      <small>
        Applies when you send from PRESENT. Steering keeps the active settings. Codex may retain changes on this thread.
      </small>
      <button className="ct-primary" disabled={busy || !selected} onClick={() => save(options)}>
        Save settings
      </button>
    </div>
  );
}

export function ThreadComposer({ navigate, target, feed, roomId, id, page, drawer, show, latest }: Props) {
  const [value, type] = useState(''),
    [mode, choose] = useState<Mode>(),
    [editing, edit] = useState<{ id: string; text: string }>(),
    [busy, wait] = useState(false),
    [notice, say] = useState(''),
    [receipt, setReceipt] = useState<{ turn: string; id: string }>();
  const viewedHolds = useRef<number | undefined>(undefined);
  const lock = useRef(false),
    input = useRef<HTMLTextAreaElement>(null);
  const { controls, thread } = feed,
    head = feed.turns[0],
    live = feed.status === 'verified';
  const active = thread?.busy || turnOpen(head);
  const action = mode ?? (active ? 'hold' : 'send');
  const [remote, setRemote] = useState<WorkspaceReply>();
  useEffect(() => {
    let liveRequest = true;
    setRemote(undefined);
    if (drawer === 'queue' && live && thread) {
      const { host, id: threadId } = thread;
      void workspacePost(roomId, { action: 'queueList', host, threadId }).then((r) => {
        if (!liveRequest) return;
        setRemote(
          r.status === 'verified' && (r.thread?.id !== threadId || r.thread.host !== host)
            ? { status: 'unverifiable', message: 'Could not verify this thread’s queue.' }
            : r,
        );
      });
    }
    return () => {
      liveRequest = false;
    };
  }, [drawer, live, thread?.host, thread?.id, roomId, controls?.revision]);
  const verified =
    receipt && feed.turns.some((t) => t.id === receipt.turn && t.items.some((i) => i.clientId === receipt.id));
  useEffect(() => {
    if (verified) {
      say('Delivered · verified in Codex');
      setReceipt(undefined);
    }
  }, [verified]);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => say(''), 8500);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (['unauthorized', 'unavailable', 'no_match', 'unverifiable'].includes(feed.status)) {
      type('');
      edit(undefined);
      say('');
      setReceipt(undefined);
      choose(undefined);
      show('');
    }
  }, [feed.status, show]);
  const destination = thread && { host: thread.host, threadId: thread.id };
  const commit = async (change: object) => {
    if (!live || !thread || !controls || lock.current) throw new ViewerNotReady('Wait for the verified thread connection.');
    lock.current = true;
    wait(true);
    say('');
    try {
      const r = await workspacePost(roomId, { ...destination, ...change });
      if (r.thread && (r.thread.id !== thread.id || r.thread.host !== thread.host))
        throw Error('Thread mismatch. Check the destination.');
      if ('change' in change && (r.status === 'saved' || r.status === 'queued')) {
        const update = change.change as { op: string; options?: ThreadOptions; id?: string; text?: string };
        const next = r.controls;
        if (
          !r.thread ||
          !next ||
          next.revision !== controls.revision + 1 ||
          (update.op === 'settings' &&
            (['model', 'speed', 'effort', 'access'] as const).some((k) => next.options[k] !== update.options?.[k])) ||
          (update.op === 'queue' && !next.queue.some((q) => q.id === update.id && q.text === update.text)) ||
          (update.op === 'remove' && next.queue.some((q) => q.id === update.id))
        )
          throw Error('Could not verify the change. Refresh the thread before retrying.');
      }
      // An agent may issue its next read as soon as this receipt resolves.
      // Publish the verified revision before the registered endpoint can be reused.
      if (r.controls && r.thread) flushSync(() => feed.updateControls(r.controls!));
      if (r.status === 'unauthorized') feed.refresh();
      say(r.message);
      return {
        status: r.status,
        message: r.message,
        threadId: thread.id,
        host: thread.host,
        turnId: r.turnId,
        submissionId: r.submissionId,
        ...(r.controls && { revision: r.controls.revision, options: r.controls.options }),
      };
    } finally {
      lock.current = false;
      wait(false);
    }
  };
  const save = (change: object) => commit({ action: 'controls', revision: controls?.revision, change });
  async function deliver(kind: Mode, text: string, queuedId?: string) {
    if (!thread || !controls || !text.trim()) throw Error('Write a follow-up first.');
    if (kind === 'hold') {
      const result = await save({ op: 'queue', text, id: queuedId ?? crypto.randomUUID() });
      return result.status === 'queued'
        ? { ...result, status: 'held' as const, sent: false, approvalRequired: true }
        : result;
    }
    if (kind === 'send' && active)
      throw Error('This turn may still be active. Choose Codex Queue, Codex Steer or Hold for review.');
    if (kind === 'steer' && (!head || !active)) throw Error('There is no active turn to steer.');
    const model = kind === 'send' ? controls.options.model ?? thread.model : thread.model;
    if (kind !== 'queue' && !model) throw Error('Select an available model in thread settings. Nothing sent.');
    const requestId = crypto.randomUUID();
    const r = await commit({
      action: 'continue',
      requestId,
      model,
      cwd: thread.cwd,
      approved: true,
      text,
      dispatch: { mode: kind, revision: controls.revision, latest: head?.id ?? null, queuedId },
    });
    if (r.status === 'accepted' && r.turnId) setReceipt({ turn: r.turnId, id: requestId });
    if (r.status === 'accepted' || r.status === 'delivered') latest();
    return r;
  }
  async function agent(c: WidgetCommand) {
    if (c.action === 'refresh' || c.action === 'close') return navigate(c);
    if (live && thread && c.action === 'read') return navigate(c);
    if (!controls || !thread || !live)
      return {
        status: feed.status === 'unauthorized' ? ('unauthorized' as const) : ('unavailable' as const),
        state: feed.status,
        message: feed.message || 'Wait for this private Codex thread to connect.',
      };
    const result = {
      status: 'verified' as const,
      threadId: thread.id,
      host: thread.host,
      turnId: head?.id ?? null,
      current: thread.model,
      title: thread.title,
      project: thread.projectName ?? thread.projectId,
      revision: controls.revision,
      drawer,
      loaded: feed.turns.length,
      more: !!feed.cursor,
      effort: thread.effort,
      options: controls.options,
      models: controls.models,
      heldCount: controls.queue.length,
      active,
    };
    switch (c.action) {
      case 'inspect':
        return {
          ...result,
          message: 'Verified the current Codex conversation.',
          messages: feed.turns.slice(0, 3).flatMap((t) =>
            t.items
              .filter((i) => i.kind === 'user' || i.kind === 'reply' || i.kind === 'progress')
              .slice(-5)
              .map((i) => ({ turnId: t.id, role: i.kind, text: i.text.slice(0, 1800) })),
          ),
        };
      case 'settings':
        show('settings');
        return {
          ...result,
          drawer: 'settings',
          message: 'Showing settings for future PRESENT follow-ups. The current Codex turn is unchanged.',
        };
      case 'queueList': {
        show('queue');
        const r = await workspacePost(roomId, { ...destination, action: 'queueList' });
        if (r.status === 'verified' && (r.thread?.id !== thread.id || r.thread.host !== thread.host))
          throw Error(stale);
        if (drawer === 'queue') setRemote(r);
        return { ...result, drawer: 'queue', status: r.status, queue: r.remoteQueue, message: r.message };
      }
      case 'held':
        viewedHolds.current = controls.revision;
        show('queue');
        return {
          ...result,
          drawer: 'queue',
          held: controls.queue,
          message: 'Showing drafts held for review in PRESENT.',
        };
      case 'configure': {
        show('settings');
        const options = resolvePreferences(controls, thread.model, c.options);
        const reply = await save({ op: 'settings', options });
        return reply.status === 'saved'
          ? {
              ...reply,
              message:
                'Verified settings for future PRESENT follow-ups. ' +
                [
                  options.model || thread.model,
                  options.speed || 'default speed',
                  options.effort || 'default effort',
                  options.access,
                ].join(' · '),
            }
          : reply;
      }
      case 'editHeldAt':
      case 'removeHeldAt': {
        const held = controls.queue[c.index - 1];
        if (!held) throw Error('No held draft at that position. Ask to show held drafts.');
        if (viewedHolds.current !== undefined && viewedHolds.current !== controls.revision)
          throw Error('The held list changed. Ask to show held drafts before editing.');
        if (c.action === 'editHeldAt' && !c.text?.trim()) throw Error('Provide replacement text for the held draft.');
        show('queue');
        const changed =
          c.action === 'editHeldAt'
            ? await deliver('hold', c.text!, held.id)
            : await save({ op: 'remove', id: held.id });
        if (changed.status === 'held' || changed.status === 'saved') viewedHolds.current = controls.revision + 1;
        return { ...changed, sent: false };
      }
      case 'editHeld':
      case 'removeHeld': {
        if (c.revision !== controls.revision || !controls.queue.some((q) => q.id === c.queuedId))
          throw Error('The held draft changed. Inspect held drafts again.');
        show('queue');
        if (c.action === 'removeHeld') return save({ op: 'remove', id: c.queuedId });
        if (!c.text) throw Error('Provide replacement text for this held draft.');
        return deliver('hold', c.text, c.queuedId);
      }
      case 'hold':
      case 'send':
      case 'steer':
      case 'queue':
        if (c.expectedTurnId !== undefined && (head?.id ?? null) !== c.expectedTurnId) throw Error(stale);
        if (c.queuedId && !controls.queue.some((q) => q.id === c.queuedId && q.text === c.text))
          throw Error('That queued message changed. Review it first.');
        return deliver(c.action, c.text, c.queuedId);
      default:
        return navigate(c);
    }
  }
  useLayoutEffect(() => {
    const last=head?.items.at(-1);
    const revision=JSON.stringify([head?.id,head?.status,last?.id,last?.status]);
    return connectWidget(id, { threadId: target.threadId, host: target.host, page, revision,run: agent });
  });
  const attempt = async (fn: () => Promise<unknown>) => {
    try {
      await fn();
    } catch (e) {
      say(e instanceof Error ? e.message : 'Check Codex before retrying.');
    }
  };
  const submit = () =>
    attempt(async () => {
      if (!value.trim()) return;
      if (editing && !controls?.queue.some((q) => q.id === editing.id && q.text === editing.text))
        throw Error('That queued message changed. Review it first.');
      const r = await deliver(editing ? 'hold' : action, value.trim(), editing?.id);
      if (['accepted', 'delivered', 'queued', 'held'].includes(r.status)) {
        type('');
        choose(undefined);
        edit(undefined);
        if (editing) show('queue');
      }
    });
  const panel = drawer === 'settings' || drawer === 'queue';
  return (
    <>
      {panel && (
        <section className="ct-drawer">
          <div className="ct-drawer-title">
            <strong>{drawer === 'settings' ? 'Thread settings' : 'Follow-ups'}</strong>
            <button aria-label="Close panel" onClick={() => show('')}>
              <Icon name="close" />
            </button>
          </div>
          {!controls || !thread || !live ? (
            <p>Reconnect to check this thread.</p>
          ) : drawer === 'settings' ? (
            <Settings
              key={controls.revision}
              controls={controls}
              thread={thread}
              busy={busy}
              at={feed.at}
              save={(options) =>
                void attempt(async () => {
                  if ((await save({ op: 'settings', options })).status === 'saved') show('');
                })
              }
            />
          ) : (
            <div className="ct-queue">
              <strong>Codex Queue</strong>
              {!remote ? (
                <p>Checking Codex…</p>
              ) : remote.remoteQueue?.length ? (
                remote.remoteQueue.map((q) => (
                  <p key={q.id}>
                    {q.text}
                    {q.screenshotAttached && <small> · Screenshot attached</small>}
                  </p>
                ))
              ) : (
                <p>{remote.status === 'verified' ? 'No pending submissions in Codex.' : remote.message}</p>
              )}
              <strong>Held for review in PRESENT</strong>
              {!controls.queue.length && <p>No held drafts. Holding never sends.</p>}
              {controls.queue.map((q) => (
                <div key={q.id}>
                  <p>{q.text}</p>
                  <div>
                    <button
                      disabled={busy || !!value}
                      onClick={() => {
                        edit(q);
                        type(q.text);
                        choose('hold');
                        show('');
                        input.current?.focus();
                      }}
                    >
                      Edit
                    </button>
                    <button disabled={busy} onClick={() => void attempt(() => save({ op: 'remove', id: q.id }))}>
                      Remove
                    </button>
                    <button
                      disabled={busy}
                      onClick={() =>
                        void attempt(async () => {
                          if ((await deliver('queue', q.text, q.id)).status === 'queued') show('');
                        })
                      }
                    >
                      Codex Queue
                    </button>
                    <button
                      className="ct-primary"
                      disabled={busy}
                      onClick={() =>
                        void attempt(async () => {
                          const r = await deliver(active ? 'steer' : 'send', q.text, q.id);
                          if (['delivered', 'accepted'].includes(r.status)) show('');
                        })
                      }
                    >
                      {active ? 'Codex Steer' : 'Send'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      )}
      {notice && (
        <button className="ct-flash" title="Dismiss" onClick={() => say('')} role="status">
          {notice}
        </button>
      )}
      <footer>
        {editing && (
          <div className="ct-edit">
            Editing held draft{' '}
            <button
              onClick={() => {
                edit(undefined);
                type('');
                choose(undefined);
                show('queue');
              }}
            >
              Cancel
            </button>
          </div>
        )}
        <div className="ct-composer">
          <textarea
            ref={input}
            value={value}
            rows={1}
            disabled={busy || !live || !controls}
            aria-label="Follow-up message"
            maxLength={8000}
            placeholder={live ? 'Follow up…' : 'Waiting for Codex…'}
            onChange={(e) => {
              if (!mode) choose(action);
              type(e.target.value);
              say('');
            }}
            onKeyDown={(e) => {
              if ((e.metaKey || e.ctrlKey) && e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
          />
          {!editing && (
            <select
              aria-label="Delivery mode"
              value={action}
              onChange={(e) => choose(e.target.value as Mode)}
              title="Hold saves privately in PRESENT. Codex Queue submits for later. Codex Steer guides the active turn."
            >
              <option value="send" disabled={active}>
                Send
              </option>
              <option value="hold">Hold for review</option>
              <option value="queue">Codex Queue</option>
              <option value="steer" disabled={!active}>
                Codex Steer
              </option>
            </select>
          )}
          <button
            className="ct-send"
            disabled={
              !live ||
              busy ||
              !value.trim() ||
              (!editing && (action === 'steer' ? !active : action === 'send' && active))
            }
            title={editing ? 'Save queued edit' : name[action] + ' follow-up (⌘ ↵)'}
            aria-label={editing ? 'Save queued edit' : name[action] + ' follow-up'}
            onClick={() => void submit()}
          >
            <Icon name={editing ? 'check' : action === 'hold' ? 'plus' : 'arrow'} size={17} />
          </button>
        </div>
      </footer>
    </>
  );
}
