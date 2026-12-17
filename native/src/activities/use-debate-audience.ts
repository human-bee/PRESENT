import { family, slot } from '../../shared/constellation';
import { useEffect, useMemo, useReducer } from 'react';
import { useMaybeEditor, useValue } from 'tldraw';
import type { Activity } from '../../shared/activity';
import { audienceSelection, type AudienceControl } from './debate-audience';

export function useDebateAudience(a: Activity): AudienceControl | undefined {
  const editor = useMaybeEditor();
  const [tick, refresh] = useReducer((i) => i + 1, 0);
  const serialized = useValue('current debate ballot', () => {
    if (!editor || a.kind !== 'debate') return '';
    const shapes = editor
      .getCurrentPageShapes()
      .filter((s) => s.type === 'present-widget' && !editor.isShapeHidden(s));
    const selection = audienceSelection(shapes, a);
    if (!selection) return '';
    return JSON.stringify({
      ...selection,
      disabled: editor.getIsReadonly() || editor.isShapeOrAncestorLocked(selection.stageId),
    });
  }, [editor, a.id, a.kind, a.epoch, tick]);
  const view = useMemo(
    () => (serialized ? (JSON.parse(serialized) as AudienceControl & { disabled: boolean }) : undefined),
    [serialized],
  );
  const deadline = view?.deadline;
  useEffect(() => {
    if (deadline == null) return;
    const timeout = setTimeout(refresh, Math.min(2_147_483_647, Math.max(1, deadline - Date.now() + 10)));
    return () => clearTimeout(timeout);
  }, [deadline]);
  if (!editor || !view || view.disabled) return view;
  return {
    ...view,
    connect(id, simulated) {
      const stage = editor.getShape(view.stageId);
      if (
        !stage ||
        stage.type !== 'present-widget' ||
        stage.props.data.activityId !== a.id ||
        editor.getIsReadonly() ||
        editor.isShapeOrAncestorLocked(stage) ||
        (id && !view.polls.some((p) => p.id === id))
      )
        return;
      editor.markHistoryStoppingPoint('Connect audience poll');
      const constellation = family(stage);
      const previous = constellation?.ballot;
      if (previous && previous !== id) {
        const prior = editor.getCurrentPageShapes().find((s) => s.id === previous);
        if (
          prior?.type === 'present-widget' &&
          slot(prior)?.a === a.id &&
          !editor.isShapeOrAncestorLocked(prior.id)
        ) {
          editor.updateShape({
            id: prior.id,
            type: prior.type,
            meta: { ...prior.meta, orbit: null },
            props: { w: 760, h: 482 },
            x: stage.x + 2020,
            y: stage.y,
          });
        }
      }
      editor.updateShape({
        id: stage.id,
        type: stage.type,
        meta: {
          ...stage.meta,
          debateAudience: id ? { poll: id, epoch: a.epoch, simulated } : null,
        },
      });
    },
  };
}
