import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { getPointerInfo, rotateSelectionHandle, SelectionForegroundOverlayUtil, setPointerCapture, useEditor, useValue, type Editor, type SelectionHandle } from 'tldraw';
import { classicShapes } from '../../shared/classic-shapes';

// At overview zoom the invisible top resize strip swallows a widget's title
// bar. Leave that strip for moving and keep the native corners and other edges.
export class RoomSelectionOverlay extends SelectionForegroundOverlayUtil {
  override getOverlays() {
    const overlays = super.getOverlays();
    const shape = this.editor.getOnlySelectedShape();
    if (!shape || this.editor.getZoomLevel() >= .6 ||
      (shape.type !== 'present-widget' && !(shape.type in classicShapes))) return overlays;
    return overlays.filter(overlay => overlay.props.handle !== 'top');
  }
}

function canSize(editor: Editor) {
  if (!editor.getInstanceState().isFocused || !editor.user.getAreKeyboardShortcutsEnabled() ||
    !editor.isIn('select.idle') || editor.getIsReadonly() || editor.getEditingShapeId() ||
    editor.menus.hasAnyOpenMenus()) return false;
  const shapes = editor.getSelectedShapes();
  return shapes.length > 0 && shapes.every(shape => {
    const util = editor.getShapeUtil(shape);
    return !editor.isShapeOrAncestorLocked(shape) && !editor.isShapeHidden(shape) &&
      util.canResize(shape) && !util.hideResizeHandles(shape);
  });
}

// Hit areas rotate with the selection. The cursor is in screen coordinates.
const grips = ['top_left', 'top', 'top_right', 'left', 'center', 'right', 'bottom_left', 'bottom', 'bottom_right'] as const;
const cursors = {
  top: 'ns-resize', bottom: 'ns-resize', left: 'ew-resize', right: 'ew-resize',
  top_left: 'nwse-resize', bottom_right: 'nwse-resize', top_right: 'nesw-resize', bottom_left: 'nesw-resize',
};

export function SelectionResize() {
  const editor = useEditor();
  const [active, setActive] = useState(false);
  const centerPress = useRef<ReturnType<typeof getPointerInfo> | null>(null);
  useEffect(() => {
    const win = editor.getContainer().ownerDocument.defaultView!;
    let held = false;
    let arrow = '';
    let lastStep = 0;
    const release = () => { held = false; centerPress.current = null; setActive(false); };
    const down = (event: KeyboardEvent) => {
      const key = event.key.toLowerCase();
      if (key === 'escape') return release();
      if (key !== 's' && key !== 'arrowup' && key !== 'arrowdown') return;
      if (event.defaultPrevented || event.isComposing || event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target;
      if (target instanceof Element && target.closest('input, textarea, select, button, [contenteditable=true], [role=textbox], [role=menu]')) {
        // Closing a camera picker returns focus to its trigger, with the tile still selected.
        if (!target.matches('.media-settings > button[aria-expanded=false]') ||
          target.closest('.media-widget')?.id !== editor.getOnlySelectedShapeId()) return;
      }

      if (key === 's') {
        if (event.repeat || !canSize(editor)) return;
        event.preventDefault();
        event.stopPropagation();
        held = true;
        setActive(true);
        return;
      }

      // Consume repeats if S was released first, or arrows would start nudging the object.
      if (!held && !(arrow === key && event.repeat)) return;
      event.preventDefault();
      event.stopPropagation();
      if (!held || !canSize(editor) || (event.repeat && event.timeStamp - lastStep < 100)) return;
      const scaleOrigin = editor.getSelectionPageBounds()?.center;
      if (!scaleOrigin) return;
      // Use the native scale factors, with a single undo step per sustained press.
      if (!event.repeat) editor.markHistoryStoppingPoint('scale selection');
      arrow = key;
      lastStep = event.timeStamp;
      const factor = key === 'arrowup' ? 1.1 : 1 / 1.1;
      editor.run(() => {
        for (const id of editor.getSelectedShapeIds()) editor.resizeShape(id, { x: factor, y: factor }, { scaleOrigin });
      });
    };
    const up = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() === 's') release();
      if (event.key.toLowerCase() === arrow) arrow = '';
    };
    win.addEventListener('keydown', down, true);
    win.addEventListener('keyup', up, true);
    win.addEventListener('blur', release);
    return () => {
      win.removeEventListener('keydown', down, true);
      win.removeEventListener('keyup', up, true);
      win.removeEventListener('blur', release);
    };
  }, [editor]);

  const box = useValue('resize selection', () => {
    if (!active || !canSize(editor)) return null;
    const bounds = editor.getSelectionRotatedPageBounds();
    const pageBounds = editor.getSelectionPageBounds();
    if (!bounds || !pageBounds) return null;
    const origin = editor.pageToViewport(bounds.point);
    const zoom = editor.getZoomLevel();
    const label = editor.pageToViewport({ x: pageBounds.center.x, y: pageBounds.y });
    const rotation = editor.getSelectionRotation();
    return {
      rotation,
      target: { left: origin.x, top: origin.y, width: bounds.w * zoom, height: bounds.h * zoom,
        transform: 'rotate(' + rotation + 'rad)' },
      label: { left: 'clamp(90px, ' + label.x + 'px, 100% - 90px)', top: Math.max(8, label.y - 38) },
    };
  }, [editor, active]);

  if (!box) return null;
  const begin = (event: PointerEvent, handle: SelectionHandle, start: ReturnType<typeof getPointerInfo>) => {
    const canvas = editor.getContainer().querySelector<HTMLElement>('.tl-canvas');
    if (!canvas || !canSize(editor)) return;
    // Hand the original press to the native gesture so offset, modifiers, cancel and undo work normally.
    setPointerCapture(canvas, event);
    editor.dispatch({ type: 'pointer', name: 'pointer_down', target: 'selection', handle, ...start });
  };
  const fromCenter = (event: PointerEvent) => {
    const start = centerPress.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.point.x, dy = event.clientY - start.point.y;
    if (Math.hypot(dx, dy) < 4) return;
    // In the center there's no nearest side. Choose once from the first drag direction.
    centerPress.current = null;
    begin(event, rotateSelectionHandle('right', Math.atan2(dy, dx) - box.rotation), start);
    editor.dispatch({ type: 'pointer', name: 'pointer_move', target: 'canvas', ...getPointerInfo(editor, event) });
  };
  return <>
    <div className="selection-resize" style={box.target}>
      <div className="selection-resize-grips" onPointerMove={fromCenter}
        onLostPointerCapture={() => { centerPress.current = null; }}>
        {grips.map(grip => <div key={grip} data-grip={grip}
          style={{ cursor: grip === 'center' ? 'move' : cursors[rotateSelectionHandle(grip, box.rotation)] }}
          onPointerDown={event => {
            if (event.button !== 0 || !event.isPrimary || event.metaKey || event.ctrlKey || !canSize(editor)) return;
            event.preventDefault();
            event.stopPropagation();
            const start = getPointerInfo(editor, event);
            if (grip !== 'center') return begin(event, grip, start);
            centerPress.current = start;
            setPointerCapture(event.currentTarget, event);
          }}/>)}
      </div>
    </div>
    <span className="selection-resize-hint" style={box.label}>Drag to resize · ↑ ↓ Scale</span>
  </>;
}
