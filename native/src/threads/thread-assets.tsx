import { useEffect, useState, useRef } from 'react';
import { HTMLContainer, createShapeId, type Editor, stopEventPropagation, useEditor, type TLShapeId } from 'tldraw';
import type { ClassicShape } from '../../shared/classic-shapes';
import { threadAssetName, turnRef, type ThreadAsset, type TurnRef } from '../../shared/thread-feed';
import { codexThreadLink } from '../../shared/feature-request';
import { workspacePost } from '../workspace-actions';
import { findOpenPosition } from '../tldraw/placement';
import { fitCanvas } from '../tldraw/focus';
import { safeThreadUrl, ThreadRichText } from './thread-rich-text';
import { z } from 'zod';

type Card = ClassicShape<'custom'>;
const assetRef = turnRef.extend({ assetId: z.string().regex(/^[0-9a-f]{24}$/), boardId: z.string() });
export type LinkedAsset = { ref: TurnRef; asset: ThreadAsset };

export function satellites(editor: Editor, id: string) {
  return editor
    .getCurrentPageShapes()
    .filter((s): s is Card => s.type === 'custom' && s.props.name === threadAssetName && s.props.state?.boardId === id);
}

export function placeAssets(editor: Editor, boardId: TLShapeId, items: LinkedAsset[], fold = false) {
  const board = editor.getShape(boardId),
    box = editor.getShapePageBounds(boardId);
  if (!board || !box || editor.getIsReadonly() || editor.isShapeOrAncestorLocked(board))
    throw Error('Choose an editable thread widget.');
  const pieces = satellites(editor, boardId);
  const occupied: Parameters<typeof findOpenPosition>[0][] = editor
    .getCurrentPageShapes()
    .flatMap((s) => editor.getShapePageBounds(s) ?? []);
  const ids = [boardId];
  editor.markHistoryStoppingPoint(fold ? 'Gather thread attachments' : 'Show thread attachments');
  editor.run(() => {
    editor.updateShape({ id: boardId, type: board.type, meta: { attachmentsFolded: fold } });
    if (fold) return;
    let y = box.y,
      x = box.maxX + 20;
    for (const { ref, asset } of items.slice(0, 12)) {
      const existing = pieces.find((s) => s.props.state?.assetId === asset.id && s.props.state.turnId === ref.turnId);
      if (existing) {
        ids.push(existing.id);
        continue;
      }
      const w = 280,
        h = asset.kind === 'image' ? 215 : 146;
      if (y + h > box.maxY && y > box.y) {
        x += w + 18;
        y = box.y;
      }
      const pos = findOpenPosition({ x, y, w, h }, occupied, 16);
      occupied.push({ ...pos, w, h });
      y = pos.y + h + 16;
      const id = createShapeId();
      editor.createShape<Card>({
        id,
        type: 'custom',
        parentId: editor.getCurrentPageId(),
        ...pos,
        props: { w, h, name: threadAssetName, customComponent: id.slice(6), state: { ...ref, boardId, assetId: asset.id } },
      });
      if (editor.getShape(id)) ids.push(id);
    }
    if (!items.length) ids.push(...pieces.map((p) => p.id));
  });
  if (!fold && ids.length === 1) throw Error('Attachment placement failed.');
  fitCanvas(editor, ids, 0, false);
}

export function AttachmentCard({ shape, roomId }: { shape: Card; roomId?: string }) {
  const editor = useEditor(),
    state = assetRef.safeParse(shape.props.state);
  const ref = state.success ? state.data : null;
  return (
    <HTMLContainer
      className="codex-thread ct-asset"
      data-private="true"
      style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}
    >
      {roomId && ref ? (
        <Preview
          key={roomId + JSON.stringify(ref)}
          roomId={roomId}
          reference={ref}
          focus={() => fitCanvas(editor, [shape.id], 0, false)}
        />
      ) : (
        <div className="ct-locked">Private attachment</div>
      )}
    </HTMLContainer>
  );
}
function Preview({ roomId, reference, focus }: { roomId: string; reference: z.infer<typeof assetRef>; focus: () => void }) {
  const { host, threadId, turnId, assetId } = reference;
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = card.current;
    function keep(e: WheelEvent) {
      if (!e.ctrlKey && !e.metaKey) e.stopPropagation();
    }
    node?.addEventListener('wheel', keep, { passive: true });
    return () => node?.removeEventListener('wheel', keep);
  }, []);
  const [asset, setAsset] = useState<ThreadAsset>(),
    [info, status] = useState('Checking source…');
  useEffect(() => {
    let closed = false;
    void workspacePost(roomId, { action: 'turn', host, threadId, turnId }).then(async (result) => {
      if (closed) return;
      const turn = result.page?.turns[0];
      if (
        result.status !== 'verified' ||
        result.thread?.host !== host ||
        result.thread.id !== threadId ||
        turn?.id !== turnId
      )
        return status(result.message);
      const found = turn.items.flatMap((i) => i.assets ?? []).find((a) => a.id === assetId);
      const root = result.roots?.indexOf(result.thread.cwd) ?? -1;
      if (found?.path && root >= 0) {
        const file = await workspacePost(roomId, { action: 'file', host, root, path: found.path });
        if (closed) return;
        if (file.status === 'verified' && file.file?.value && file.roots?.[root] === result.thread.cwd) {
          if (file.file.kind === 'file') found.document = file.file.value;
          else if (file.file.kind === 'image') found.preview = file.file.value;
        }
      }
      setAsset(found);
      status(found ? 'Preview unavailable here.' : 'Attachment unavailable.');
    });
    return () => {
      closed = true;
    };
  }, [roomId, host, threadId, turnId, assetId]);
  const href = asset?.href && safeThreadUrl(asset.href);
  return (
    <>
      <header>
        <span className="ct-grip" />
        <strong>{asset?.title || 'Attachment'}</strong>
      </header>
      <div ref={card} className="ct-asset-body" onPointerDown={stopEventPropagation} onDoubleClick={stopEventPropagation}>
        {asset?.preview ? (
          <button onClick={focus} title="Focus attachment">
            <img src={asset.preview} alt={asset.title} />
          </button>
        ) : asset?.document ? (
          <ThreadRichText text={asset.document} needle="" />
        ) : (
          <span>{info}</span>
        )}
      </div>
      <a
        href={href || codexThreadLink(threadId)}
        rel="noopener noreferrer"
        target="_blank"
        onPointerDown={stopEventPropagation}
      >
        {href ? 'Open source' : 'Open in Codex'} ↗
      </a>
    </>
  );
}
