import { useState, type PointerEvent } from 'react';
import type { FaceProps } from './timer';

// Operate locally while dragging. The room receives a single atomic edit on
// release. A simultaneous remote edit or phase change cancels the gesture.
export function useTimeDrag({ timer, status, turn, apply }: FaceProps, keep: boolean, axis: 'x' | 'y' | 'dial') {
  const [drag, setDrag] = useState<{
    x: number;
    y: number;
    start: string;
    change: number;
    scale: number;
    angle: number;
  } | null>(null);
  const key = JSON.stringify([turn, timer, keep]);
  const min = keep
    ? 0
    : -Math.min(120, Math.max(0, Math.ceil((status.phase?.remainingMs ?? status.remainingMs) / 1000) - 1));
  const max = keep
    ? (status.next?.seconds ?? 1) - 1
    : Math.min(120, Math.floor((86_400_000 - timer.durationMs) / 1000));
  const changed = (delta: number) => {
    if (delta) apply({ command: keep ? 'transfer' : delta < 0 ? 'shorten' : 'extend', seconds: Math.abs(delta) });
  };
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    if (!drag || drag.start !== key) return 0;
    let delta = (axis === 'x' ? e.clientX - drag.x : drag.y - e.clientY) / drag.scale;
    if (axis === 'dial') {
      const parent = e.currentTarget.parentElement;
      if (!parent) return 0;
      const box = parent.getBoundingClientRect();
      const angle = Math.atan2(e.clientY - box.y - box.height / 2, e.clientX - box.x - box.width / 2);
      delta = Math.atan2(Math.sin(angle - drag.angle), Math.cos(angle - drag.angle)) * 165;
    }
    const seconds = axis === 'x' ? (delta * timer.durationMs) / 692000 : delta * 0.8;
    return Math.min(max, Math.max(min, Math.round(seconds / 5) * 5));
  };
  return {
    shift: drag?.start === key ? drag.change : 0,
    handlers: {
      onPointerDown: (e: PointerEvent<HTMLButtonElement>) => {
        if (!e.isPrimary || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const parent = e.currentTarget.parentElement;
        if (!parent) return;
        const box = parent.getBoundingClientRect();
        setDrag({
          x: e.clientX,
          y: e.clientY,
          change: 0,
          start: key,
          scale: box.width / parent.offsetWidth,
          angle: Math.atan2(e.clientY - box.y - box.height / 2, e.clientX - box.x - box.width / 2),
        });
      },
      onPointerMove: (e: PointerEvent<HTMLButtonElement>) => {
        if (drag) setDrag({ ...drag, change: move(e) });
      },
      onPointerCancel: () => setDrag(null),
      onLostPointerCapture: () => setDrag(null),
      onPointerUp: (e: PointerEvent<HTMLButtonElement>) => {
        if (!drag) return;
        changed(move(e));
        setDrag(null);
      },
      onClick: (e: React.MouseEvent<HTMLButtonElement>) => {
        if (e.detail === 0) changed(Math.min(max, 30));
      },
    },
  };
}
