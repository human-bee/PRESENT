import { DevicePicker, MicrophonePicker } from './microphone-picker';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { stopEventPropagation, useEditor } from 'tldraw';
import { useCanvasMedia } from './media-context';
import { Icon } from '../icons';

export function MediaTileSettings({ participantId }: { participantId: string }) {
  const media = useCanvasMedia();
  const editor = useEditor();
  const [open, setOpen] = useState(false);
  const local = media?.participants.find((person) => person.id === participantId && person.isLocal);
  const available = Boolean(local);
  const menuId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);

  // Use the browser's top layer so zoom, rotation and overflow on the tile
  // cannot scale or clip the device picker. Keep it beside its trigger.
  useLayoutEffect(() => {
    const button = trigger.current, panel = menu.current;
    if (!open) return;
    if (!button || !panel) { setOpen(false); return; }
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !panel.matches(':popover-open')) return;
      event.preventDefault();
      event.stopPropagation();
      panel.hidePopover();
    };
    // The canvas can consume a tap before the browser dismisses the popover.
    const outside = (event: PointerEvent) => {
      const target = event.target;
      if (target instanceof Node && !button.contains(target) && !panel.contains(target)) panel.hidePopover();
    };
    // Transforms from pan, zoom and dragging a pin don't fire a resize event.
    let frame = 0;
    const place = () => {
      const rect = button.getBoundingClientRect();
      const below = rect.bottom + 6, above = rect.top - panel.offsetHeight - 6;
      const top = below + panel.offsetHeight > innerHeight - 8 && above >= 8 ? above : below;
      const x = Math.max(8, Math.min(rect.right - panel.offsetWidth, innerWidth - panel.offsetWidth - 8));
      const y = Math.max(8, Math.min(top, innerHeight - panel.offsetHeight - 8));
      const position = 'translate(' + Math.round(x) + 'px, ' + Math.round(y) + 'px)';
      if (panel.style.transform !== position) panel.style.transform = position;
      frame = requestAnimationFrame(place);
    };
    place();
    window.addEventListener('pointerdown', outside, true);
    window.addEventListener('keydown', dismiss, true);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener('pointerdown', outside, true);
      window.removeEventListener('keydown', dismiss, true);
    };
  }, [open, available]);
  if (!local || !media) return null;
  return (
    <div
      className="media-settings"
      onTouchStart={editor.markEventAsHandled}
      onTouchEnd={editor.markEventAsHandled}
      onPointerDown={stopEventPropagation}
      onPointerUp={stopEventPropagation}
      onDoubleClick={stopEventPropagation}
      onKeyDown={stopEventPropagation}
      onWheel={stopEventPropagation}
    >
      <button
        type="button"
        aria-label="Camera and microphone settings"
        aria-expanded={open}
        ref={trigger}
        popoverTarget={menuId}
      >
        <Icon name="settings" size={16} />
      </button>
      <div className="media-settings-menu" role="group" aria-label="Camera and microphone settings"
        ref={menu} id={menuId} popover="auto"
        onToggle={event => setOpen(event.currentTarget.matches(':popover-open'))}>
        {open && <>
          <button type="button" onClick={() => void media.toggleCamera?.()}>
            {media.camera ? 'Turn camera off' : 'Turn camera on'}
          </button>
          <button type="button" onClick={() => void media.toggleMic?.()}>
            {media.mic ? 'Mute microphone' : 'Unmute microphone'}
          </button>
          <MicrophonePicker disabled={media.mic} />
          <DevicePicker
            camera={{
              current: local.stream?.getVideoTracks()[0]?.getSettings().deviceId || media.cameraDeviceId,
              select: async (id) => {
                await media.setDevice?.('videoinput', id);
              },
            }}
          />
        </>}
      </div>
    </div>
  );
}
