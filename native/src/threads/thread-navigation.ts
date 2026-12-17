import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { Editor, TLShapeId } from 'tldraw';
import type { ViewRequest, CanvasThreadAction } from '../../shared/thread-actions';
import {
  turnMatches,
  threadRef,
  sameThread,
  threadWidgetName,
  type ThreadRef,
  type VisibleTurn,
} from '../../shared/thread-feed';
import type { useThreadFeed } from './use-thread-feed';
import type { Drawer } from './thread-compose';
import { linkTurn } from './thread-source';
import { placeAssets, satellites, type LinkedAsset } from './thread-assets';

type Screen = {
  feed: ReturnType<typeof useThreadFeed>;
  target: ThreadRef;
  id: TLShapeId;
  editor: Editor;
  list: RefObject<HTMLDivElement | null>;
  needle: string;
  jumped: string;
  drawer: Drawer;
  follow: boolean;
  show: (drawer: Drawer) => void;
  search: (value: string) => void;
  jump: (turn: string) => void;
  followTail: (follow: boolean) => void;
  newest: () => void;
  to: (turn: string) => void;
  choices: LinkedAsset[];
  reset: () => void;
};
const wait = () => new Promise<void>((resolve) => setTimeout(resolve, 20));
const rowFor = (view: HTMLDivElement, id: string) =>
  Array.from(view.querySelectorAll<HTMLElement>('[data-turn]')).find((row) => row.dataset.turn === id);
const onScreen = (view: HTMLElement, element: HTMLElement) => {
  const frame = view.getBoundingClientRect(),
    box = element.getBoundingClientRect();
  return box.bottom > frame.top && box.top < frame.bottom;
};
function current(screen: Screen) {
  const { feed, list, jumped, follow } = screen;
  if (jumped) return feed.turns.find((t) => t.id === jumped);
  if (!follow && list.current) {
    const view = list.current;
    const visible = Array.from(view.querySelectorAll<HTMLElement>('[data-turn]')).find((row) => onScreen(view, row));
    if (visible) return feed.turns.find((t) => t.id === visible.dataset.turn);
  }
  return feed.turns[0];
}

// Only use the viewer's projected items. Never return raw events, HTML,
// attachment bodies, private execution records or reasoning.
export function excerpts(turn: VisibleTurn, tools: boolean, offset = 0) {
  const visible = turn.items.filter((i) =>
    tools ? i.kind === 'tool' : ['user', 'reply', 'progress'].includes(i.kind),
  );
  const text = visible
    .map((i) => (tools ? [i.text, i.status, i.result].filter(Boolean).join('\n') : i.kind + ' · ' + i.text))
    .join('\n\n');
  const end = offset + 6000;
  const newest =
    !tools &&
    visible
      .slice()
      .reverse()
      .find((i) => i.kind === 'reply' || i.kind === 'progress');
  return {
    turnId: turn.id,
    status: turn.status,
    text: text.slice(offset, end),
    ...(newest &&
      offset === 0 &&
      text.length > end && { latest: { role: newest.kind, text: newest.text.slice(0, 1800) } }),
    offset,
    ...(text.length > end && { nextOffset: end }),
    count: visible.length,
  };
}
function snippet(turn: VisibleTurn, query: string) {
  const found =
    turn.items
      .flatMap((i) => [i.text, i.result, i.status, ...(i.assets ?? []).map((a) => a.title)])
      .find((s) => s?.toLowerCase().includes(query.toLowerCase())) ?? turn.id;
  const index = found.toLowerCase().indexOf(query.toLowerCase());
  return { turnId: turn.id, snippet: found.slice(Math.max(0, index - 70), index + query.length + 135) };
}
export function useThreadNavigation(screen: Screen) {
  const latest = useRef<Screen | null>(null),
    serial = useRef(0);
  useLayoutEffect(() => {
    latest.current = screen;
  });
  useLayoutEffect(
    () => () => {
      latest.current = null;
      serial.current++;
    },
    [],
  );
  return async function navigate(c: ViewRequest | CanvasThreadAction) {
    const marker = ++serial.current;
    const { editor, id, target } = screen;
    const base = { ...target, shapeId: id, action: c.action };
    const get = (live = true) => {
      const s = latest.current,
        shape = editor.getShape(id);
      const ref = threadRef.safeParse(
        shape?.type === 'custom' && shape.props.name === threadWidgetName ? shape.props.state : null,
      );
      if (
        !s ||
        marker !== serial.current ||
        !s.list.current ||
        !editor.getCurrentPageShapeIds().has(id) ||
        !ref.success ||
        !sameThread(ref.data, target)
      )
        throw Error('The widget changed or the command was superseded. Check the selection.');
      if (
        live &&
        (s.feed.status !== 'verified' || s.feed.thread?.id !== target.threadId || s.feed.thread.host !== target.host)
      )
        throw Error('Private history unavailable. ' + (s.feed.message || 'Wait for the verified connection.'));
      return s;
    };
    const ok = (message: string, data: Record<string, unknown> = {}) => ({
      ...base,
      status: 'verified' as const,
      message,
      ...data,
    });
    const missing = (message: string, incomplete = false) => ({
      ...base,
      status: incomplete ? ('unverifiable' as const) : ('no_match' as const),
      message,
      complete: !incomplete,
    });
    const start = get(false);
    if (c.action === 'refresh') {
      const then = start.feed.at;
      start.feed.refresh();
      for (let i = 0; i < 150; i++) {
        await wait();
        const s = get(false);
        if (s.feed.at !== then && s.feed.status === 'verified') return ok('Reconnected to the verified thread.');
        if (s.feed.status === 'unauthorized') break;
      }
      return missing('Refresh requested. The live connection is still unverified.', true);
    }
    if (c.action === 'close') {
      start.reset();
      start.show('');
      start.search('');
      await wait();
      return get(false).drawer === '' ? ok('Closed the thread panel.') : missing('The panel did not close.', true);
    }
    const s = get();
    const row = () => get().list.current!;
    const started = Date.now();
    // On a long conversation, stop on the first sufficient page. A later
    // request can continue from the same cursor. Never infer no match on error.
    const load = async (until: (state: Screen) => boolean) => {
      for (let i = 0; i < 24 && !until(get()); i++) {
        const { feed } = get();
        if (!feed.cursor || feed.pageError || Date.now() - started > 14000) break;
        if (!feed.older) await feed.more();
        for (let n = 0; n < 150 && get().feed.cursor === feed.cursor && !get().feed.pageError; n++) await wait();
        if (get().feed.cursor === feed.cursor) break;
      }
      return get();
    };
    const notFound = (message: string) =>
      get().feed.cursor || get().feed.pageError
        ? missing('History is incomplete. Load earlier turns or retry the connection.', true)
        : missing(message);
    const reveal = async (t: VisibleTurn, query = '') => {
      const view = get();
      view.reset();
      view.followTail(false);
      view.search(query);
      view.show(query ? 'search' : '');
      view.jump(t.id);
      await wait();
      get().to(t.id);
      await wait();
      const node = rowFor(row(), t.id);
      if (get().jumped !== t.id || !node || !onScreen(row(), node))
        throw Error('Could not verify the turn in the widget.');
      return node;
    };
    const focus = current(s);
    if (c.action === 'attachments') {
      s.reset();
      s.show('attachments');
      s.search('');
      await wait();
      const now = get();
      if (now.drawer !== 'attachments') return missing('Could not open the attachment panel.', true);
      return ok(now.choices.length + ' attachments in loaded turns.', {
        attachments: now.choices
          .slice(0, 50)
          .map(({ ref, asset }) => ({ turnId: ref.turnId, assetId: asset.id, title: asset.title, kind: asset.kind })),
        more: !!now.feed.cursor || now.choices.length > 50,
        folded: !!editor.getShape(id)?.meta.attachmentsFolded,
      });
    }
    if (c.action === 'spread' || c.action === 'gather') {
      const fold = c.action === 'gather';
      const choices = c.index
        ? s.choices.slice(c.index - 1, c.index)
        : s.choices
            .filter((a) => (!c.turnId || a.ref.turnId === c.turnId) && (!c.assetId || a.asset.id === c.assetId))
            .slice(0, 12);
      if (!fold && !choices.length)
        return missing('No matching attachment in loaded turns. Check the attachments panel.', !!s.feed.cursor);
      if (fold && !satellites(editor, id).length) return missing('There are no attachment cards to gather.');
      placeAssets(editor, id, fold ? [] : choices, fold);
      const pieces = satellites(editor, id);
      if (
        editor.getShape(id)?.meta.attachmentsFolded !== fold ||
        (!fold &&
          choices.some(
            (a) => !pieces.some((p) => p.props.state?.turnId === a.ref.turnId && p.props.state.assetId === a.asset.id),
          ))
      )
        return missing('Could not verify all requested cards. Check the canvas.', true);
      s.show('');
      return ok(
        fold ? 'Gathered the attachment cards.' : 'Showing ' + choices.length + ' attachment cards beside the thread.',
        { count: pieces.length, folded: fold },
      );
    }
    if (c.action === 'loadEarlier') {
      const before = s.feed.turns.length;
      const after = await load((state) => state.feed.turns.length > before);
      const added = after.feed.turns.length - before;
      if (!added) return notFound('Already at the beginning of the thread.');
      const turn = after.feed.turns[before];
      await reveal(turn);
      return ok('Loaded ' + added + ' earlier turns.', { turnId: turn.id, more: !!after.feed.cursor });
    }
    if (c.action === 'scrollDown' || c.action === 'scrollUp') {
      s.reset();
      s.show('');
      s.search('');
      s.jump('');
      s.followTail(false);
      await wait();
      const view = row(),
        before = view.scrollTop;
      view.scrollTop += (c.action === 'scrollUp' ? -1 : 1) * Math.max(1, Math.floor(view.clientHeight * 0.8));
      await wait();
      const now = current(get());
      return ok(before === view.scrollTop ? 'Reached the edge of loaded history.' : 'Scrolled inside the thread.', {
        turnId: now?.id,
        more: !!get().feed.cursor,
        changed: before !== view.scrollTop,
      });
    }
    if (
      c.action === 'search' ||
      c.action === 'nextMatch' ||
      c.action === 'previousMatch' ||
      (c.action === 'jump' && c.index)
    ) {
      const q = c.action === 'search' ? c.query?.trim() : s.needle;
      if (q && q.length > 200) return missing('Shorten the search to 200 characters or fewer.', true);
      if (!q) {
        if (c.action !== 'search') return missing('Search this thread before stepping through results.');
        s.show('search');
        s.jump('');
        await wait();
        return get().drawer === 'search'
          ? ok('Opened search in this thread.')
          : missing('Could not open search.', true);
      }
      const matches = (screen: Screen) => screen.feed.turns.filter((t) => turnMatches(t, q));
      const currentIndex = matches(s).findIndex((t) => t.id === s.jumped);
      const i =
        c.action === 'jump'
          ? c.index! - 1
          : c.action === 'search' || currentIndex < 0
            ? 0
            : currentIndex + (c.action === 'nextMatch' ? 1 : -1);
      const after = await load((view) => matches(view).length > i);
      const results = matches(after),
        hit = results[i];
      if (!hit) {
        if (c.action === 'search') {
          s.reset();
          s.show('search');
          s.search(q);
          s.jump('');
          s.followTail(false);
        }
        if (i < 0) return missing('Already at the newest matching turn.');
        return notFound(results.length ? 'No further matching turn.' : 'No matches in this thread.');
      }
      await reveal(hit, q);
      return ok(
        'Showing match ' +
          (i + 1) +
          ' of ' +
          results.length +
          (after.feed.cursor ? ' in loaded turns.' : ' in this thread.'),
        {
          query: q,
          index: i + 1,
          turnId: hit.id,
          match: snippet(hit, q),
          matches: results.slice(i, i + 6).map((t) => snippet(t, q)),
          complete: !after.feed.cursor,
        },
      );
    }
    let t = focus;
    if (['read', 'jump', 'tools', 'collapseTools', 'link', 'unlink'].includes(c.action) && 'turnId' in c && c.turnId)
      t = (await load((view) => view.feed.turns.some((turn) => turn.id === c.turnId))).feed.turns.find(
        (turn) => turn.id === c.turnId,
      );
    else if (c.action === 'jump') return missing('Give an exact turn ID or a result number.');
    else if (c.action === 'first') {
      const view = await load(() => false);
      if (view.feed.cursor) return notFound('Cannot reach the beginning.');
      t = view.feed.turns.at(-1);
    } else if (c.action === 'latest') t = s.feed.turns[0];
    else if (c.action === 'older' || c.action === 'newer') {
      const position = (view: Screen) => view.feed.turns.findIndex((item) => item.id === focus?.id);
      const view = c.action === 'older' ? await load((v) => position(v) + 1 < v.feed.turns.length) : s;
      const from = position(view);
      if (from < 0) return missing('The focused turn changed. Choose a turn first.', true);
      if (!from && c.action === 'newer') return missing('Already at the latest turn.');
      t = view.feed.turns[from + (c.action === 'older' ? 1 : -1)];
    }
    if (!t) return notFound('No matching turn available.');
    if (c.action === 'link' || c.action === 'unlink') {
      if (!c.promptId) return missing('Select the widget and one text prompt to link this turn.');
      linkTurn(editor, c.promptId as TLShapeId, { ...target, turnId: t.id }, c.action === 'unlink');
      return ok(
        c.action === 'link' ? 'Linked the turn to the prompt. Nothing sent.' : 'Unlinked the turn. Nothing sent.',
        { turnId: t.id, promptId: c.promptId, sent: false },
      );
    }
    const tools = c.action === 'tools' || c.action === 'collapseTools';
    if (c.action === 'latest') {
      s.reset();
      s.newest();
      await wait();
      const view = row();
      if (view.scrollHeight - view.clientHeight - view.scrollTop > 3)
        return missing('Could not verify the latest position.', true);
      t = get().feed.turns[0];
      if (!t) return missing('The latest turn changed. Ask again.', true);
    } else if (c.action !== 'read' || c.turnId) {
      // Expanding a result should not discard the user's search or match position.
      const node = await reveal(t, t.id === s.jumped ? s.needle : '');
      if (tools) {
        const logs = Array.from(node.querySelectorAll('details'));
        if (!logs.length) return missing('No visible tool calls in this turn.');
        const open = c.action === 'tools';
        logs.forEach((log) => {
          log.open = open;
        });
        get().to(t.id);
        if (logs.some((log) => log.open !== open)) return missing('Could not verify tool display.', true);
        if (!open) return ok('Collapsed the tool activity.', { turnId: t.id });
      }
    }
    const data = excerpts(t, tools, 'offset' in c ? c.offset : 0);
    const { thread, cursor } = get().feed;
    if (!tools && (!data.count || !data.text.trim()))
      return {
        ...base,
        status: 'unavailable' as const,
        message: 'Connected to the thread, but there are no readable messages here. Try a different turn.',
      };
    return ok(
      tools
        ? 'Showing tool activity in the private widget.'
        : 'Reading “' + thread!.title + '” on ' + (target.host === 'macbook' ? 'MacBook' : 'Mac Mini') + '.',
      { title: thread!.title, turnId: t.id, turn: data, more: !!cursor },
    );
  };
}
