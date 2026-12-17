import { createContext, useContext, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { HTMLContainer, stopEventPropagation, useEditor, useValue, type TLShapeId } from 'tldraw';
import type { ClassicShape } from '../../shared/classic-shapes';
import { Icon } from '../icons';
import { ThreadRichText, highlight } from './thread-rich-text';
import { AttachmentCard, placeAssets, satellites, type LinkedAsset } from './thread-assets';
import { ThreadComposer, type Drawer } from './thread-compose';
import { threadRef, turnMatches, type ThreadRef, type TurnItem, type VisibleTurn } from '../../shared/thread-feed';
import { linkTurn, linkedTo, promptText, type CitationRequest } from './thread-source';
import { useThreadNavigation } from './thread-navigation';
import { useThreadFeed } from './use-thread-feed';
import './thread-widget.css';

type Access = { roomId: string; draft: (request: CitationRequest) => Promise<unknown> };
export const ThreadAccess = createContext<Access | null>(null);

export function CodexThreadWidget({ shape }: { shape: ClassicShape<'custom'> }) {
  const access = useContext(ThreadAccess),
    target = threadRef.safeParse(shape.props.state);
  return (
    <HTMLContainer
      className="codex-thread"
      id={shape.id}
      data-private="true"
      style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}
    >
      {access && target.success ? (
        <Conversation
          shape={shape}
          key={access.roomId + target.data.host + target.data.threadId}
          access={access}
          target={target.data}
        />
      ) : (
        <div className="ct-locked">
          <strong>Codex thread</strong>
          <span>{access ? 'Invalid thread reference' : 'Private · Access required'}</span>
        </div>
      )}
    </HTMLContainer>
  );
}
export function PrivateAttachment({ shape }: { shape: ClassicShape<'custom'> }) {
  const access = useContext(ThreadAccess);
  return <AttachmentCard shape={shape} roomId={access?.roomId} />;
}
function turnBody(turn: VisibleTurn, needle: string, add: (asset: LinkedAsset['asset']) => void) {
  const body: ReactNode[] = [];
  const files = (i: TurnItem) =>
    i.assets?.map((a) => (
      <button className="ct-chip" key={a.id} title="Show beside thread" onClick={() => add(a)}>
        <Icon name="paperclip" size={14} />
        <span>{highlight(a.title, needle)}</span>
      </button>
    ));
  let activity: TurnItem[] = [];
  const flush = () => {
    if (!activity.length) return;
    const entries = activity;
    activity = [];
    const found =
      !!needle &&
      entries.some((i) => [i.text, i.result, i.status].some((s) => s?.toLowerCase().includes(needle.toLowerCase())));
    const active = entries.some((i) => i.status === 'inProgress');
    body.push(
      <details key={'log' + entries[0].id + (found ? needle : '')} open={found || active || undefined}>
        <summary>
          {entries.length === 1 ? entries[0].text : entries.length + ' tool calls'}
          {entries.some((i) => i.status === 'failed')
            ? ' · ' + entries.filter((i) => i.status === 'failed').length + ' failed'
            : active
              ? ' · running'
              : ''}
        </summary>
        {entries.map((i) => (
          <div key={i.id} className="ct-tool">
            <strong>{highlight(i.text, needle)}</strong> {i.status && highlight(i.status, needle)}
            <pre>{i.result ? highlight(i.result, needle) : 'No shareable output'}</pre>
          </div>
        ))}
      </details>,
      ...entries.flatMap((i) => files(i) ?? []),
    );
  };
  for (const item of turn.items) {
    if (item.kind === 'tool') {
      activity.push(item);
      continue;
    }
    flush();
    const tag = {
      user: item.via === 'codex' ? 'Via Codex' : 'You',
      reply: 'Codex',
      progress: 'Progress',
      unavailable: 'Unavailable',
    }[item.kind];
    body.push(
      <div key={item.id} className={'ct-msg ct-' + item.kind}>
        <span className="ct-author">{tag}</span>
        <ThreadRichText text={item.text} needle={needle} />
        {files(item)}
      </div>,
    );
  }
  flush();
  return body.length ? body : <p>No readable items in this turn.</p>;
}

function Conversation({ access, target, shape }: { access: Access; target: ThreadRef; shape: ClassicShape<'custom'> }) {
  const [drawer, show] = useState<Drawer>('');
  const panel = useRef<HTMLElement>(null);
  const editor = useEditor();
  const [query, search] = useState(''),
    needle = query.trim();
  const feed = useThreadFeed(access.roomId, target, !!needle);
  const [jumped, jump] = useState('');
  const [choosing, choose] = useState('');
  const [filter, filterPrompts] = useState('');
  const [notice, notify] = useState('');
  const [follow, followTail] = useState(true);
  const list = useRef<HTMLDivElement>(null);
  const prompts = useValue(
    'thread prompt links',
    () =>
      editor.getCurrentPageShapes().flatMap((s) => {
        const text = promptText(editor, s);
        return text
          ? [{ id: s.id, text, links: linkedTo(s, target), selected: editor.getSelectedShapeIds().includes(s.id) }]
          : [];
      }),
    [editor, target.host, target.threadId],
  );
  const selected = prompts.filter((p) => p.selected);
  const matches = useMemo(() => (needle ? feed.turns.filter((t) => turnMatches(t, needle)) : []), [needle, feed.turns]);
  const live = feed.status === 'verified';
  const message = live
    ? 'Following'
    : feed.status === 'connecting'
      ? 'Connecting'
      : feed.status === 'no_match'
        ? 'Not found'
        : feed.status === 'unauthorized'
          ? 'Access denied'
          : feed.status === 'disconnected'
            ? 'Disconnected'
            : feed.status === 'stale'
              ? 'Stale'
              : 'Unavailable';
  const earlier = feed.cursor && live;
  const turnList = useMemo(() => [...feed.turns].reverse(), [feed.turns]);
  const to = (turnId: string) => {
    const view = list.current;
    const row = Array.from(view?.querySelectorAll<HTMLElement>('[data-turn]') ?? []).find(
      (e) => e.dataset.turn === turnId,
    );
    if (!row || !view) return;
    const hit = row.querySelector<HTMLElement>('mark') ?? row;
    const scale = view.getBoundingClientRect().height / view.offsetHeight || 1;
    view.scrollTop += (hit.getBoundingClientRect().top - view.getBoundingClientRect().top) / scale - 45;
    jump(turnId);
    followTail(false);
  };
  const newest = () => {
    show('');
    search('');
    jump('');
    followTail(true);
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  };
  useLayoutEffect(() => {
    if (follow && !needle && !choosing && list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [feed.turns, follow, needle, choosing]);
  const attach = (id: TLShapeId, turnId: string, remove = false) => {
    if (!live) return;
    try {
      linkTurn(editor, id, { ...target, turnId }, remove);
      choose('');
      filterPrompts('');
      notify(remove ? 'Turn unlinked.' : 'Turn linked. Nothing sent.');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Link unavailable.');
    }
  };
  const step = (direction: number) => {
    if (!matches.length) return;
    const i = matches.findIndex((t) => t.id === jumped);
    to(matches[i < 0 ? 0 : (i + direction + matches.length) % matches.length].id);
  };
  const controls = {
    onPointerDown: stopEventPropagation,
    onPointerUp: stopEventPropagation,
    onDoubleClick: stopEventPropagation,
    onWheel: stopEventPropagation,
    onTouchStart: (e: React.TouchEvent) => editor.markEventAsHandled(e),
    onTouchEnd: (e: React.TouchEvent) => editor.markEventAsHandled(e),
  };
  const activeMatch = matches.findIndex((t) => t.id === jumped);
  const shortTime = feed.at
    ? new Date(feed.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : '';
  const host = target.host === 'mini' ? 'Mac Mini' : 'MacBook';
  const count = feed.controls?.queue.length ?? 0;
  const choices = feed.turns.flatMap((t) =>
    t.items.flatMap((i) => i.assets?.map((asset) => ({ asset, ref: { ...target, turnId: t.id } })) ?? []),
  );
  const pieces = useValue('Codex satellites', () => satellites(editor, shape.id).length, [editor, shape.id]);
  const toggle = (d: Drawer) => {
    show(drawer === d ? '' : d);
    search('');
    jump('');
    notify('');
  };
  function place(items: LinkedAsset[], fold = false) {
    try {
      placeAssets(editor, shape.id, items, fold);
      show('');
    } catch (e) {
      notify(e instanceof Error ? e.message : 'Cannot place the attachment.');
    }
  }
  const navigate = useThreadNavigation({
    feed,
    target,
    id: shape.id,
    editor,
    list,
    needle,
    jumped,
    drawer,
    follow,
    show,
    search,
    jump,
    followTail,
    newest,
    to,
    choices,
    reset: () => {
      choose('');
      filterPrompts('');
      notify('');
    },
  });
  const working =
    feed.turns[0]?.status === 'inProgress' ||
    (feed.turns[0]?.status === 'unconfirmed' &&
      !!feed.lastActivity &&
      (feed.at ?? Date.now()) - feed.lastActivity < 35000);
  const stateLabel = live ? (working ? 'Working' : 'Live') : message;
  useLayoutEffect(() => {
    const root = panel.current;
    if (!root) return;
    // tldraw installs a native wheel handler above the shape, before React
    // delegation. Let the nested scroll containers handle trackpads directly.
    const keep = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
    };
    root.addEventListener('wheel', keep, { passive: true });
    return () => root.removeEventListener('wheel', keep);
  }, []);
  return (
    <>
      <header title="Drag to move">
        <span className="ct-grip" />
        <div className="ct-name">
          <strong title={feed.title}>{feed.title || 'Codex thread'}</strong>
          <div className="ct-byline">
            <span
              className="ct-status"
              data-state={feed.status}
              title={live ? 'Last checked ' + shortTime : feed.message}
            >
              {stateLabel}
            </span>
            <span>
              Codex · {host} · Private
              {feed.thread?.projectId !== undefined && (
                <> · {feed.thread.projectName ?? feed.thread.projectId ?? 'No project'}</>
              )}
            </span>
          </div>
        </div>
        <nav aria-label="Thread tools" {...controls}>
          <button
            title="Search this thread"
            aria-label="Search thread"
            aria-pressed={drawer === 'search'}
            onClick={() => toggle('search')}
          >
            <Icon name="search" />
          </button>
          {!!(choices.length || pieces) && (
            <button
              title="Attachments"
              aria-label="Attachments"
              aria-pressed={drawer === 'attachments'}
              onClick={() => toggle('attachments')}
            >
              <Icon name="paperclip" />
            </button>
          )}
          <button
            title="Codex Queue and held drafts"
            aria-label="Codex Queue and held drafts"
            aria-pressed={drawer === 'queue'}
            onClick={() => toggle('queue')}
          >
            <Icon name="layers" />
            {count > 0 && <sup>{count}</sup>}
          </button>
          <button
            title="Thread settings"
            aria-label="Thread settings"
            aria-pressed={drawer === 'settings'}
            onClick={() => toggle('settings')}
          >
            <Icon name="settings" />
          </button>
        </nav>
      </header>
      <section
        ref={panel}
        className="ct-interactive"
        {...controls}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Escape') {
            show('');
            search('');
            choose('');
            notify('');
          }
        }}
        onKeyUp={(e) => e.stopPropagation()}
      >
        {!live && feed.message && (
          <div role="status" className="ct-warn">
            {feed.message} {feed.turns.length > 0 && 'Last verified copy.'}
            <button onClick={feed.refresh}>Retry</button>
          </div>
        )}
        {drawer === 'attachments' && (
          <section className="ct-drawer">
            <div className="ct-drawer-title">
              <strong>Attachments</strong>
              <button aria-label="Close panel" onClick={() => show('')}>
                <Icon name="close" />
              </button>
            </div>
            <div className="ct-shelf">
              {!!choices.length && (
                <button className="ct-primary" disabled={!live} onClick={() => place(choices)}>
                  Spread {Math.min(choices.length, 12)} beside thread
                </button>
              )}
              {!!pieces && (
                <button onClick={() => place([], !shape.meta.attachmentsFolded)}>
                  {shape.meta.attachmentsFolded ? 'Show cards' : 'Gather cards'}
                </button>
              )}
              {choices.map((c) => (
                <button key={c.asset.id + c.ref.turnId} disabled={!live} onClick={() => place([c])}>
                  <Icon name="paperclip" size={15} />
                  {c.asset.title}
                </button>
              ))}
              <small>From loaded turns. Cards stay private and link to the original turn.</small>
            </div>
          </section>
        )}
        {drawer === 'search' && (
          <div className="ct-search">
            <input
              autoFocus
              type="search"
              aria-label="Search this thread"
              value={query}
              placeholder="Search conversation"
              onChange={(e) => {
                search(e.target.value);
                jump('');
                notify('');
                followTail(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  step(e.shiftKey ? -1 : 1);
                } else if (e.key === 'Escape') newest();
              }}
            />
            {needle && (
              <>
                <span aria-live="polite">
                  {activeMatch >= 0 ? activeMatch + 1 + ' / ' : ''}
                  {matches.length}
                  {earlier && !feed.pageError ? '…' : ''}
                </span>
                <button disabled={!matches.length} aria-label="Previous match" onClick={() => step(-1)}>
                  ↑
                </button>
                <button disabled={!matches.length} aria-label="Next match" onClick={() => step(1)}>
                  ↓
                </button>
              </>
            )}
          </div>
        )}
        {needle && !jumped && (
          <div className="ct-results">
            {matches.slice(0, 50).map((t) => {
              const fields = t.items.flatMap((i) => [i.text, i.result ?? '']);
              const text = fields.find((v) => v.toLowerCase().includes(needle.toLowerCase())) ?? t.id;
              const index = text.toLowerCase().indexOf(needle.toLowerCase());
              return (
                <button type="button" data-result-turn={t.id} key={t.id} onClick={() => to(t.id)}>
                  <span>{highlight(text.slice(Math.max(0, index - 24), index + 90), needle)}</span>
                  <small>↳ {t.id.slice(-8)}</small>
                </button>
              );
            })}
            {!matches.length && (
              <small>
                {earlier && !feed.pageError
                  ? 'Searching earlier turns…'
                  : !live || feed.pageError
                    ? 'Search incomplete'
                    : 'No matches in this thread'}
              </small>
            )}
            {matches.length > 50 && <small>Showing the first 50. Use the arrows to reach every match.</small>}
          </div>
        )}
        {notice && (
          <button className="ct-notice" onClick={() => notify('')} aria-label="Dismiss thread notice">
            {notice} ×
          </button>
        )}
        <div
          className="ct-scroll"
          role="log"
          aria-label="Codex conversation"
          tabIndex={0}
          ref={list}
          onScroll={(e) => {
            const el = e.currentTarget;
            if (!needle && !choosing) followTail(el.scrollHeight - el.scrollTop - el.clientHeight < 32);
          }}
        >
          {earlier && (
            <button
              className="ct-more"
              disabled={feed.older}
              onClick={() => {
                followTail(false);
                void feed.more();
              }}
            >
              {feed.older ? 'Checking…' : 'Earlier turns'}
            </button>
          )}
          {feed.pageError && <p>{feed.pageError}</p>}
          {live && !feed.turns.length && <p>No saved turns yet. Watching for updates.</p>}
          {turnList.map((t) => {
            const linked = prompts.filter((p) => p.links.some((l) => l.turnId === t.id));
            return (
              <article key={t.id} data-turn={t.id} data-jump={jumped === t.id}>
                <div className="ct-turn">
                  <button title={t.id} aria-label={'Jump to turn ' + t.id} onClick={() => to(t.id)}>
                    {t.startedAt
                      ? new Date(t.startedAt * 1000).toLocaleString([], {
                          month: 'short',
                          day: 'numeric',
                          hour: 'numeric',
                          minute: '2-digit',
                        })
                      : 'Turn ' + t.id.slice(-6)}
                  </button>
                  <small>
                    {t.status === 'unconfirmed'
                      ? working && t.id === feed.turns[0]?.id
                        ? 'Active recently'
                        : 'Status pending'
                      : t.status === 'inProgress'
                        ? 'Working…'
                        : t.status === 'completed'
                          ? null
                          : t.status}
                  </small>
                  <button
                    aria-label={selected.length === 1 ? 'Link selected prompt' : 'Link prompt'}
                    title={selected.length === 1 ? 'Link selected prompt' : 'Link prompt'}
                    disabled={!live}
                    onClick={() => {
                      notify('');
                      filterPrompts('');
                      if (selected.length === 1) attach(selected[0].id, t.id);
                      else choose(choosing === t.id ? '' : t.id);
                    }}
                  >
                    <Icon name="link" size={14} /> {selected.length === 1 ? 'Link selection' : 'Link'}
                  </button>
                </div>
                {choosing === t.id && (
                  <div className="ct-chooser">
                    <input
                      aria-label="Find a canvas prompt"
                      placeholder="Find a prompt on this page"
                      value={filter}
                      onChange={(e) => filterPrompts(e.target.value)}
                    />
                    {prompts.length === 0 && <small>Add a text prompt on this page first.</small>}
                    {prompts
                      .filter((p) => p.text.toLowerCase().includes(filter.toLowerCase()))
                      .slice(0, 30)
                      .map((p) => (
                        <button key={p.id} onClick={() => attach(p.id, t.id)}>
                          {p.text.slice(0, 92)}
                        </button>
                      ))}
                    <button onClick={() => choose('')}>Cancel</button>
                  </div>
                )}
                {linked.map((p) => (
                  <div className="ct-link" key={p.id}>
                    <span title={p.text}>↗ {p.text.slice(0, 64)}</span>
                    <button
                      disabled={!live}
                      onClick={async () => {
                        try {
                          await access.draft({ promptId: p.id, turn: { ...target, turnId: t.id } });
                        } catch (e) {
                          notify(e instanceof Error ? e.message : 'Could not read the linked turn.');
                        }
                      }}
                    >
                      Draft from link
                    </button>
                    <button
                      disabled={!live}
                      title="Unlink turn"
                      aria-label="Unlink turn"
                      onClick={() => attach(p.id, t.id, true)}
                    >
                      ×
                    </button>
                  </div>
                ))}
                {turnBody(t, needle, (asset) => place([{ asset, ref: { ...target, turnId: t.id } }]))}
              </article>
            );
          })}
        </div>
        {(needle || !follow) && (
          <button className="ct-latest" onClick={newest}>
            Latest ↓
          </button>
        )}
        <ThreadComposer
          navigate={navigate}
          target={target}
          feed={feed}
          roomId={access.roomId}
          page={shape.parentId}
          id={shape.id}
          drawer={drawer}
          show={show}
          latest={newest}
        />
      </section>
    </>
  );
}
