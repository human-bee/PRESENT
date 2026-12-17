import { revealEdits } from './focus';
import { isEqual, type Editor, type TLBinding, type TLRecord, type TLShape, type TLShapeId } from 'tldraw';

type NativeRecord = TLShape | TLBinding;
type Change = { before?: NativeRecord; after?: NativeRecord };
type Operation = { pageId: string; changes: Change[] };
const history = new WeakMap<Editor, Operation>();
const native = (record: TLRecord): record is NativeRecord => record.typeName === 'shape' || record.typeName === 'binding';
const keyOf = (change: Change) => (change.after ?? change.before!).id;
const targets = (changes: Change[]) => changes.map(keyOf).filter((id): id is TLShapeId => id.startsWith('shape:'));

export function assistantTargets(editor: Editor) {
  const last = history.get(editor);
  return last?.pageId === editor.getCurrentPageId() ? targets(last.changes) : [];
}

// Only intercept synchronous writes inside this invocation. Waiting for speech,
// network, paint or screenshots here would also collect unrelated human edits.
export function rememberEdit<T>(editor: Editor | null, apply: () => T): T {
  if (!editor) return apply();
  let result!: T;
  const diff = editor.store.extractingChanges(() => { result = apply(); });
  const changes: Change[] = [];
  for (const after of Object.values(diff.added)) if (native(after)) changes.push({ after });
  for (const before of Object.values(diff.removed)) if (native(before)) changes.push({ before });
  for (const [before, after] of Object.values(diff.updated)) {
    if (native(before) && native(after) && !isEqual(before, after)) changes.push({ before, after });
  }
  if (changes.length) history.set(editor, { pageId: editor.getCurrentPageId(), changes });
  return result;
}

// Some voice tools commit through the room server. Accept only the records
// returned by its synchronous mutation, never everything seen during the call.
export function rememberServerEdit(editor: Editor | null, pageId: string, changes?: Change[]) {
  if (!editor) return;
  if (changes?.length) history.set(editor, { pageId, changes });
  else if (!changes) history.delete(editor);
}

type Fields = Record<string, unknown>;
function inverse<T extends object>(prior: T, written: T, live: T, path: string): T {
  const before = prior as Fields, after = written as Fields, current = live as Fields;
  const result = { ...current };
  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (isEqual(before[key], after[key])) continue;
    if (key === 'props' && before[key] && after[key] && current[key]) {
      result[key] = inverse(before[key] as Fields, after[key] as Fields, current[key] as Fields, path);
      continue;
    }
    if (!isEqual(current[key], after[key])) {
      const field = key === 'x' || key === 'y' ? 'position' : key === 'richText' ? 'text' : key;
      throw new Error('The ' + field + ' of ' + path + ' changed after my edit.');
    }
    if (Object.hasOwn(before, key)) result[key] = before[key];
    else delete result[key];
  }
  return result as T;
}

export function undoAssistantEdit(editor: Editor | null) {
  if (!editor || editor.getIsReadonly()) throw new Error('Open an editable canvas to undo an assistant edit.');
  const last = history.get(editor);
  if (!last) return { status: 'empty', message: 'There is no assistant canvas edit to undo in this tab.' };
  if (last.pageId !== editor.getCurrentPageId()) {
    return { status: 'conflict', message: 'My last edit was on another page. Return there to undo it.' };
  }
  const shapeIds = targets(last.changes);
  const undoIds = new Set(last.changes.map(keyOf));
  const expected = new Map<NativeRecord['id'], NativeRecord | undefined>();
  const restored: NativeRecord[] = [];
  const remove: NativeRecord['id'][] = [];
  let mark: string | undefined;
  try {
    // Validate the whole operation before changing even one object.
    for (const change of last.changes) {
      const { before, after } = change;
      const id = keyOf(change);
      const live = editor.store.get(id);
      if (live?.typeName === 'shape' && (!editor.getCurrentPageShapeIds().has(live.id) ||
          editor.isShapeOrAncestorLocked(live) || editor.isShapeHidden(live))) {
        throw new Error(id + ' moved to another page, was hidden or is now locked.');
      }
      if (!before || !after) {
        if (!isEqual(live, after)) throw new Error(id + ' was edited, removed or replaced.');
        if (live?.typeName === 'shape' && (
          editor.getBindingsInvolvingShape(live.id).some(binding => !undoIds.has(binding.id)) ||
          editor.getSortedChildIdsForParent(live.id).some(child => !undoIds.has(child)))) {
          throw new Error(id + ' has a new connection or child.');
        }
        if (before) restored.push(before);
        else remove.push(id);
        expected.set(id, before);
        continue;
      }
      if (!live || !native(live) || live.typeName !== after.typeName || live.type !== after.type ||
          (live.typeName === 'shape' && after.typeName === 'shape' && live.parentId !== after.parentId)) {
        throw new Error(id + ' was removed, replaced or reparented.');
      }
      const label = live.typeName === 'shape' && editor.getShapeUtil(live).getText(live)?.trim();
      const previous = inverse(before, after, live, label ? '“' + label.slice(0, 64) + '”' : id);
      restored.push(previous);
      expected.set(id, previous);
    }
    for (const item of restored) {
      const links = item.typeName === 'shape' ? [item.parentId] : [item.fromId, item.toId];
      for (const id of links) {
        if (!editor.store.has(id) && !restored.some(record => record.id === id)) {
          throw new Error('A required parent or connection is missing.');
        }
      }
    }
    mark = editor.markHistoryStoppingPoint('Undo assistant canvas edit');
    const actual = editor.store.extractingChanges(() => editor.run(() => {
      if (remove.length) editor.store.remove(remove);
      if (restored.length) editor.store.put(restored);
    }));
    for (const [id, value] of expected) {
      if (!isEqual(editor.store.get(id), value)) throw new Error('The canvas did not confirm the reversal of ' + id + '.');
    }
    const touched = [...Object.values(actual.added), ...Object.values(actual.removed),
      ...Object.values(actual.updated).map(([, after]) => after)];
    if (touched.some(record => native(record) && !undoIds.has(record.id))) {
      throw new Error('Undo would also change another object or connection.');
    }
    revealEdits(editor, shapeIds);
    history.delete(editor);
    return { status: 'verified', shapeIds, removedIds: remove.filter(id => id.startsWith('shape:')),
      message: 'Undid my last canvas edit on ' + shapeIds.length + (shapeIds.length === 1 ? ' object.' : ' objects.') };
  } catch (cause) {
    if (mark) editor.bailToMark(mark);
    return { status: 'conflict', message: 'Undo conflict. ' +
      (cause instanceof Error ? cause.message : 'The document changed.') + ' Nothing was overwritten.' };
  }
}
