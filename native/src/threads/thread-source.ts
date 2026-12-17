import { createShapeId, type TLShapeId, type Editor, type TLShape } from 'tldraw';
import { codexThreadLink, FEATURE_REQUEST_LIMIT } from '../../shared/feature-request';
import {
  threadWidgetName,
  threadRef,
  turnRefs,
  sameTurn,
  sameThread,
  type TurnRef,
  type ThreadRef,
} from '../../shared/thread-feed';
import type { ClassicShape } from '../../shared/classic-shapes';
import type { ThreadEntry } from '../../shared/codex-workspace';
import { workspacePost } from '../workspace-actions';
import { findOpenPosition } from '../tldraw/placement';
import { fitCanvas } from '../tldraw/focus';

export function openThreadWidget(editor: Editor | null, thread: ThreadEntry) {
  if (!editor || editor.getIsReadonly()) throw Error('Open an editable canvas first.');
  const ref = threadRef.parse({ host: thread.host, threadId: thread.id });
  const page = editor.getCurrentPageId();
  const existing = editor.getCurrentPageShapes().find((s) => {
    if (s.type !== 'custom' || s.props.name !== threadWidgetName) return false;
    const r = threadRef.safeParse(s.props.state);
    return r.success && sameThread(r.data, ref);
  });
  const id = existing?.id ?? createShapeId();
  if (!existing) {
    const screen = editor.getViewportScreenBounds(),
      view = editor.getViewportPageBounds();
    const size = { w: screen.w < 600 ? 368 : 542, h: Math.max(438, Math.min(648, screen.h - 182)) };
    const pos = findOpenPosition(
      { ...size, x: view.center.x - size.w / 2, y: view.center.y - size.h / 2 },
      editor.getCurrentPageShapes().flatMap((s) => editor.getShapePageBounds(s) ?? []),
    );
    editor.markHistoryStoppingPoint('Open Codex thread');
    editor.createShape<ClassicShape<'custom'>>({
      id,
      type: 'custom',
      parentId: page,
      ...pos,
      props: { ...size, name: threadWidgetName, customComponent: id.slice(6), state: ref },
    });
  }
  const shape = editor.getShape(id);
  const r = threadRef.safeParse(shape?.type === 'custom' ? shape.props.state : null);
  if (!shape || shape.parentId !== page || !r.success || !sameThread(r.data, ref))
    throw Error('Could not verify the thread widget on this page.');
  fitCanvas(editor, [id], 0, false);
  return id;
}

// A verified handoff keeps the shape ID, dimensions, position and existing citations.
export function switchThreadHost(editor: Editor | null, from: ThreadRef, thread: ThreadEntry, selectedId?: string) {
  if (!editor || thread.id !== from.threadId || thread.host === from.host)
    throw Error('Move blocked. Check the original thread.');
  const refs = editor.getCurrentPageShapes().flatMap((s) => {
    if (s.type !== 'custom' || s.props.name !== threadWidgetName) return [];
    const ref = threadRef.safeParse(s.props.state);
    return ref.success && ref.data.threadId === thread.id ? [{ shape: s, ref: ref.data }] : [];
  });
  if (!refs.length && !selectedId) return;
  const existing = selectedId
    ? refs.find((item) => item.shape.id === selectedId)
    : refs.length === 1
      ? refs[0]
      : undefined;
  if (
    !existing ||
    existing.ref.host !== from.host ||
    editor.getIsReadonly() ||
    editor.isShapeOrAncestorLocked(existing.shape)
  )
    throw Error('Move blocked. Check for duplicate or locked widgets and select the original on this page.');
  const id = existing.shape.id;
  const state = { host: thread.host, threadId: thread.id };
  editor.markHistoryStoppingPoint('Switch Codex thread host');
  editor.updateShape<ClassicShape<'custom'>>({ id, type: 'custom', props: { state } });
  const after = editor.getShape(id);
  const ref = threadRef.safeParse(after?.type === 'custom' ? after.props.state : null);
  if (!ref.success || !sameThread(ref.data, state))
    throw Error('Could not verify the new host. Check the widget before continuing.');
  return id;
}

export function promptText(editor: Editor, shape?: TLShape) {
  if (!shape || !['text', 'note', 'geo'].includes(shape.type) || shape.parentId !== editor.getCurrentPageId())
    return '';
  return editor.getShapeUtil(shape).getText(shape)?.trim() ?? '';
}
export function linkTurn(editor: Editor, prompt: TLShapeId, ref: TurnRef, unlink = false) {
  const shape = editor.getShape(prompt);
  if (!shape || !promptText(editor, shape) || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(shape))
    throw Error('Choose an editable text prompt on this page.');
  const current = turnRefs(shape.meta.presentCodexTurns);
  const next = current.filter((t) => !sameTurn(t, ref));
  if (!unlink) next.push(ref);
  if (next.length > 8) throw Error('This prompt already has eight links. Unlink one first.');
  editor.markHistoryStoppingPoint(unlink ? 'Unlink Codex turn' : 'Link Codex turn');
  editor.updateShape({ id: shape.id, type: shape.type, meta: { presentCodexTurns: next } });
  const after = editor.getShape(prompt);
  if (
    !after ||
    turnRefs(after.meta.presentCodexTurns).some((t) => sameTurn(t, ref)) === unlink ||
    promptText(editor, after) !== promptText(editor, shape)
  )
    throw Error('The prompt link could not be verified.');
}

export type CitationRequest = { promptId: string; turn?: TurnRef };
export type Citation = { text: string; thread: ThreadEntry; source: string; prompt: string; ref: TurnRef };
export async function readCitation(roomId: string, editor: Editor | null, request: CitationRequest): Promise<Citation> {
  const id = request.promptId as TLShapeId,
    shape = editor?.getShape(id);
  const prompt = editor && promptText(editor, shape);
  if (!editor || !shape || !prompt) throw Error('Select the linked text prompt first.');
  const refs = turnRefs(shape.meta.presentCodexTurns);
  const ref = request.turn ? refs.find((t) => sameTurn(t, request.turn!)) : refs.length === 1 ? refs[0] : undefined;
  if (!ref)
    throw Error(
      refs.length
        ? 'Which turn should I cite? Choose Draft on that turn in the widget.'
        : 'Link a Codex turn to this prompt first.',
    );
  const result = await workspacePost(roomId, { action: 'turn', ...ref });
  if (result.status !== 'verified' || !result.thread) throw Error(result.message);
  const turn = result.page?.turns[0];
  if (
    !turn ||
    turn.id !== ref.turnId ||
    result.thread.host !== ref.host ||
    result.thread.id !== ref.threadId ||
    result.page?.turns.length !== 1
  )
    throw Error('Codex did not verify that exact turn.');
  const current = editor.getShape(id);
  if (
    !current ||
    promptText(editor, current) !== prompt ||
    !turnRefs(current.meta.presentCodexTurns).some((t) => sameTurn(t, ref))
  )
    throw Error('The linked prompt changed. Select it again.');
  const user = turn.items.find((i) => i.kind === 'user');
  const answer = turn.items.filter((i) => i.kind === 'reply').at(-1)?.text;
  const source =
    codexThreadLink(ref.threadId) + '\nTurn ' + ref.turnId + ' · ' + (ref.host === 'mini' ? 'Mac Mini' : 'MacBook');
  const clip = (text: string, n: number) => (text.length > n ? text.slice(0, n - 1) + '…' : text);
  const n = Math.min(940, Math.floor((FEATURE_REQUEST_LIMIT - source.length - 170) / 3));
  const text = [
    user && (user.via === 'codex' ? 'Via Codex · ' : 'You · ') + clip(user.text, n),
    answer && 'Codex · ' + clip(answer, n),
  ]
    .filter(Boolean)
    .join('\n');
  if (!text) throw Error('No readable prompt or reply was exposed for that turn.');
  return { ref, text, source, thread: result.thread, prompt: clip(prompt, n) };
}
export function linkedTo(shape: TLShape, thread: ThreadRef) {
  return turnRefs(shape.meta.presentCodexTurns).filter((t) => sameThread(t, thread));
}
