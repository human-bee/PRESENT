import { Box, TLDOCUMENT_ID, type Editor, type TLShapeId } from 'tldraw';
import { voiceViewCommand } from '../../shared/voice-native';
import { COMPACT_DEBATE_WIDTH, readRoomOS } from '../../shared/activity';

function isDebateStage(editor: Editor, ids: TLShapeId[]) {
  const candidates = ids.length ? ids : [...editor.getCurrentPageShapeIds()];
  if (candidates.length !== 1) return false;
  const shape = editor.getShape(candidates[0]);
  if (shape?.type !== 'present-widget' || shape.props.data.capability !== 'activity-stage') return false;
  const document = editor.store.get(TLDOCUMENT_ID);
  return readRoomOS(document ? [document] : []).activities.some(
    activity => activity.kind === 'debate' && activity.id === shape.props.data.activityId,
  );
}

/** Frame content inside the usable canvas, including the quiet room overlays. */
export function fitCanvas(editor: Editor, ids: TLShapeId[] = [], duration = 220, select = true) {
  const targets = ids.filter(id => editor.getShape(id));
  const boxes = targets.flatMap(id => { const box = editor.getShapePageBounds(id); return box ? [box] : []; });
  const bounds = boxes.length ? Box.Common(boxes) : editor.getCurrentPageBounds();
  if (!bounds?.w || !bounds.h) return;
  const compact = editor.getViewportScreenBounds().w < 650 && isDebateStage(editor, targets);
  // Keep the mobile selection toolbar away from the card controls.
  if (compact) editor.setSelectedShapes([]);
  else if (targets.length && select) editor.setSelectedShapes(targets);
  frameBounds(editor, bounds, duration, compact, 1.25);
}

// Stop a previous animated reveal from hiding the next voice edit mid-readback.
export function revealEdits(editor: Editor, ids: TLShapeId[]) {
  editor.stopCameraAnimation();
  const view = editor.getViewportPageBounds(), z = editor.getZoomLevel();
  if (ids.some(id => {
    const box = editor.getShapePageBounds(id);
    return box && (box.x < view.x + 48 / z || box.maxX > view.maxX - 48 / z ||
      box.y < view.y + 112 / z || box.maxY > view.maxY - 154 / z);
  })) fitCanvas(editor, ids, 0, false);
}

// The camera calculation is shared with Fit everything. Voice framing never
// selects shapes, clears the selection or crops a mobile debate stage.
function frameBounds(editor: Editor, bounds: Box, duration: number, compact: boolean, maxZoom: number) {
  const screen = editor.getViewportScreenBounds(), narrow = screen.w < 650;
  const contentWidth = compact ? Math.min(bounds.w, COMPACT_DEBATE_WIDTH) : bounds.w;
  const contentLeft = bounds.x + (bounds.w - contentWidth) / 2;
  const inset = { left: compact ? 120 : narrow ? 58 : 96, right: narrow ? 20 : 40, top: narrow ? 126 : 150, bottom: narrow ? 188 : 195 };
  const width = Math.max(100, screen.w - inset.left - inset.right), height = Math.max(100, screen.h - inset.top - inset.bottom);
  const z = Math.max(.05, Math.min(maxZoom, width / Math.max(1, contentWidth), height / Math.max(1, bounds.h)));
  editor.setCamera({ x: (inset.left + (width - contentWidth * z) / 2) / z - contentLeft,
    y: (inset.top + (height - bounds.h * z) / 2) / z - bounds.y, z }, { animation: { duration } });
}

export function setVoiceView(editor: Editor | null, raw: unknown) {
  if (!editor) throw new Error('Open the canvas to change the view.');
  const command = voiceViewCommand.parse(raw);
  const selection = editor.getSelectedShapeIds();
  let outcome = '';
  let failure = '';
  if (command === 'focus_on' || command === 'focus_off') {
    const enabled = command === 'focus_on';
    if (editor.getInstanceState().isFocusMode !== enabled) editor.updateInstanceState({ isFocusMode: enabled });
    if (editor.getInstanceState().isFocusMode !== enabled) failure = 'Focus Mode did not change.';
  } else {
    const selected = command === 'zoom_selection';
    const bounds = selected ? editor.getSelectionPageBounds() : editor.getCurrentPageBounds();
    if (!bounds) failure = selected ? 'Select an object to zoom to.' : 'There are no objects on this page to fit.';
    else if (editor.getCameraOptions().isLocked) failure = 'The camera is locked.';
    else {
      frameBounds(editor, bounds, 0, false, selected ? Infinity : 1.25);
      const view = editor.getViewportPageBounds();
      const fits = view.x <= bounds.x + 1 && view.y <= bounds.y + 1 &&
        view.maxX >= bounds.maxX - 1 && view.maxY >= bounds.maxY - 1;
      if (!fits) failure = 'The zoom limit prevents the full ' + (selected ? 'selection' : 'page') + ' from fitting.';
      else outcome = selected ? 'Framed the selection.' : 'Fit the canvas to your view.';
    }
  }
  const focusMode = editor.getInstanceState().isFocusMode;
  const { x, y, w, h } = editor.getViewportPageBounds();
  const zoom = editor.getZoomLevel();
  const state = 'Focus Mode is ' + (focusMode ? 'on' : 'off') + '. Zoom is ' + Math.round(zoom * 100) + '%.';
  return {
    status: failure ? 'failed' : 'verified', command, focusMode, zoom, viewport: { x, y, w, h },
    selectionCount: selection.length, message: [failure || outcome, state].filter(Boolean).join(' '),
  };
}

export async function focusResult(editor: Editor, ids: TLShapeId[], select = true, duration = 220) {
  const started = performance.now();
  while (performance.now() - started < 1500) {
    if (ids.some(id => editor.getShape(id))) { fitCanvas(editor, ids, duration, select); return; }
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
  }
}
