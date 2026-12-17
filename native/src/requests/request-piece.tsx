import { FeatureRequestsContext, SavedEditor } from './saved-editor';
import type { SavedRequest } from './saved-command';
import { useContext, useLayoutEffect, useRef, useState } from 'react';
import { findOpenPosition } from '../tldraw/placement';
import { HTMLContainer, stopEventPropagation, useEditor, useValue, type TLShapeId } from 'tldraw';
import { verdicts } from './auto-retest';
import { boardRow, isRequestBoard, type Board, type SharedRequest } from './request-board';
import { requestPieceHeight, toggleRequestFocus } from './request-layout';

export const labels: Record<SharedRequest['status'], string> = {
  open: 'Open draft', saved: 'Saved', needs_attention: 'Needs attention', submitted: 'Submitted',
  queued: 'Follow-up queued', delivered: 'Follow-up delivered', delivery_failed: 'Follow-up failed',
  ready: 'Ready to retest', passed: 'Retest passed', failed: 'Still broken', discarded: 'Discarded',
};

export function RequestPiece({ shape }: { shape: Board }) {
  const editor = useEditor();
  const { boardId, requestId } = shape.props.state ?? {};
  const board = useValue('request source', () => typeof boardId === 'string' ? editor.getShape(boardId as TLShapeId) : undefined, [editor, boardId]);
  const row = useValue('request record', () =>
    isRequestBoard(board) && typeof requestId === 'string' ? boardRow(editor, board, requestId) : undefined,
    [editor, board, requestId]);
  const controls=useContext(FeatureRequestsContext);
  const [editing,setEditing]=useState<SavedRequest>();
  const editable=typeof boardId==='string' && typeof requestId==='string' && controls?.drafts.savedRequests.lookup(boardId,requestId);
  const expanded = !!shape.meta.requestHome;
  const content = useRef<HTMLDivElement>(null);
  const [copy, setCopy] = useState('Copy full text');
  const canFocus = useValue('request focus', () => !editor.getIsReadonly() && !editor.isShapeOrAncestorLocked(shape)
    && shape.parentId === editor.getCurrentPageId() && !shape.rotation, [editor, shape]);
  useLayoutEffect(() => {
    const node = content.current;
    if (!node || !canFocus || !row?.text || expanded || editing) return;
    const measure = () => {
      const current = editor.getShape<Board>(shape.id);
      if (!current || current.meta.requestHome || !node.isConnected || !node.offsetHeight) return;
      const h = requestPieceHeight(node.offsetHeight);
      if (Math.abs(current.props.h - h) < 8) return;
      const { x, y, props: { w } } = current;
      const point = h > current.props.h ? findOpenPosition({ x, y, w, h }, editor.getCurrentPageShapes()
        .filter(s => s.id !== current.id).flatMap(s => editor.getShapePageBounds(s) ?? []), 12) : { x, y };
      editor.run(() => editor.updateShape<Board>({ id: current.id, type: 'custom', ...point, props: { h } }), { history: 'ignore' });
    };
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, [editor, shape.id, canFocus, expanded, row?.text, editing]);
  return <HTMLContainer className="request-piece" id={shape.id} data-private="true" data-status={row?.status}
    data-expanded={expanded} style={{ width: shape.props.w, height: shape.props.h, pointerEvents: 'all' }}>
    <header title="Drag to move">
      <span className="request-grip" aria-hidden="true"/>
      <strong className="request-state">{row?.approvalPending ? 'Held for review' : row ? labels[row.status] : 'Request unavailable'}</strong>
      {canFocus && editable && !editing && <button type="button" className="edit-request" aria-label="Edit draft"
        onPointerDown={stopEventPropagation} onPointerUp={stopEventPropagation} onDoubleClick={stopEventPropagation}
        onTouchStart={e=>editor.markEventAsHandled(e)} onTouchEnd={e=>editor.markEventAsHandled(e)}
        onClick={()=>{ controls?.drafts.savedRequests.remember(editable.boardId,editable.id);setEditing(editable); }}>Edit</button>}
      {canFocus && isRequestBoard(board) && (expanded || row?.text) &&
        <button type="button" aria-expanded={expanded} aria-label={expanded ? 'Back to requests' : 'Expand request'}
          onPointerDown={stopEventPropagation} onPointerUp={stopEventPropagation} onDoubleClick={stopEventPropagation}
          onTouchStart={e => editor.markEventAsHandled(e)} onTouchEnd={e => editor.markEventAsHandled(e)}
          onClick={() => toggleRequestFocus(editor, board, shape)}>{expanded ? '↙ Back' : '↗'}</button>}
    </header>
    {row?.text && <div className="request-scroll" onPointerDown={stopEventPropagation}
      onPointerUp={stopEventPropagation} onDoubleClick={stopEventPropagation} onWheel={stopEventPropagation}
      onTouchStart={e => editor.markEventAsHandled(e)} onTouchEnd={e => editor.markEventAsHandled(e)}>
      {editing ? <SavedEditor draft={editing} close={()=>setEditing(undefined)}/> :
      <div ref={content} className="request-body">
        {row.title && !row.text.startsWith(row.title) && <h3>{row.title}</h3>}
        {row.check && row.status === 'ready' && <small>Auto-check · {verdicts[row.check]}</small>}
        {row.fix && <p className="feature-fix">{row.fix}</p>}
        <p>{row.text}</p>
        <button type="button" onClick={async () => {
          try { await navigator.clipboard.writeText(row.text); setCopy('Copied'); }
          catch { setCopy('Select text to copy'); }
          setTimeout(() => setCopy('Copy full text'), 2000);
        }}>{copy}</button>
      </div>}
    </div>}
  </HTMLContainer>;
}
