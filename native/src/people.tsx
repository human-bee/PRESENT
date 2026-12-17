import { cornerRects } from './media/corners';
import { useEffect, useState, useRef, type PointerEvent } from 'react';
import type { Participant } from '../shared/room';
import { TrackVideo } from './media/media-elements';
import type { useMedia } from './media/use-media';

export type PeopleLayout = 'floating' | 'right' | 'corners' | 'gallery';
export function People({
  layout,
  participants,
  selfId,
  media,
  place,
}: {
  layout: PeopleLayout;
  participants: Participant[];
  selfId: string;
  media: ReturnType<typeof useMedia>;
  place: (id: string, name: string, kind: 'participant' | 'screen-share') => void;
}) {
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem('present:hide-people') === 'true';
    } catch {
      return false;
    }
  });
  useEffect(() => {
    try {
      localStorage.setItem('present:hide-people', String(hidden));
    } catch {}
  }, [hidden]);
  const cameras = participants.filter((person) =>
    media.participants.some((item) => item.id === person.id && item.camera),
  );
  const visible = layout !== 'floating' && cameras.length ? cameras : participants;
  const activeLayout = hidden || !cameras.length ? 'floating' : layout;
  const [size, setSize] = useState(() => [window.innerWidth, window.innerHeight]);
  const [places, setPlaces] = useState(() => new Map<string, number>());
  const [drag, setDrag] = useState<{ id: string; corner: number; dx: number; dy: number }>();
  const press = useRef<{ id: string; pointer: number; x: number; y: number; corner?: number } | undefined>(
    undefined,
  );
  const suppressClick = useRef(false);
  useEffect(() => {
    const resize = () => setSize([window.innerWidth, window.innerHeight]);
    const cancel = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && press.current) {
        press.current = undefined;
        setDrag(undefined);
      }
    };
    window.addEventListener('resize', resize);
    window.addEventListener('keydown', cancel);
    return () => {
      window.removeEventListener('resize', resize);
      window.removeEventListener('keydown', cancel);
    };
  }, []);
  const corners = activeLayout === 'corners';
  const ids = corners ? cameras.map((c) => c.id) : [];
  const rects = cornerRects(ids, places, size[0], size[1]);
  const preview =
    drag && corners ? cornerRects(ids, new Map(places).set(drag.id, drag.corner), size[0], size[1]) : rects;
  const move = (e: PointerEvent<HTMLButtonElement>) => {
    const start = press.current;
    if (!start || start.pointer !== e.pointerId) return;
    const dx = e.clientX - start.x,
      dy = e.clientY - start.y;
    if (start.corner === undefined && Math.hypot(dx, dy) < 5) return;
    suppressClick.current = true;
    start.corner = Number(e.clientX >= size[0] / 2) + 2 * Number(e.clientY >= size[1] / 2);
    setDrag({ id: start.id, corner: start.corner, dx, dy });
  };
  function finish(e: PointerEvent<HTMLButtonElement>, commit: boolean) {
    const start = press.current;
    if (!start || start.pointer !== e.pointerId) return;
    const target = start.corner;
    if (commit && corners && target !== undefined)
      setPlaces((current) => new Map(current).set(start.id, target));
    press.current = undefined;
    setDrag(undefined);
  }
  return (
    <section data-layout={activeLayout} className="people" aria-label="People in this room">
      <button
        type="button"
        className="people-visibility"
        aria-label={hidden ? 'Show people previews' : 'Hide people previews'}
        title={hidden ? 'Show people previews' : 'Hide people previews'}
        aria-expanded={!hidden}
        onClick={() => setHidden(!hidden)}
      >
        {hidden ? 'People' : '−'}
      </button>
      {drag && preview.has(drag.id) && (
        <div aria-hidden="true" className="corner-preview" style={preview.get(drag.id)} />
      )}
      {!hidden &&
        visible.map((person) => {
          const video = media.participants.find((p) => p.id === person.id);
          const moving = corners && drag?.id === person.id;
          const rect = moving ? rects.get(person.id) : preview.get(person.id);
          return (
            <button
              type="button"
              onPointerDown={(e) => {
                if (!e.isPrimary || e.button !== 0) return;
                suppressClick.current = false;
                if (!corners) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                press.current = { id: person.id, pointer: e.pointerId, x: e.clientX, y: e.clientY };
              }}
              onPointerMove={move}
              onPointerUp={(e) => finish(e, true)}
              onPointerCancel={(e) => finish(e, false)}
              onLostPointerCapture={(e) => finish(e, false)}
              onClick={(e) => {
                if (e.detail && suppressClick.current) return;
                place(person.id, person.name, 'participant');
                setHidden(true);
              }}
              title={`Place ${person.name}'s camera on the canvas`}
              aria-label={`Place ${person.name}'s camera on the canvas`}
              key={person.id}
              data-self={person.id === selfId}
              className={`person${video?.camera ? ' has-video' : ''}${video?.speaking ? ' speaking' : ''}`}
              style={
                {
                  '--person-color': person.color,
                  ...rect,
                  ...(moving && drag
                    ? {
                        transform: 'translate(' + drag.dx + 'px,' + drag.dy + 'px)',
                        zIndex: 4,
                        opacity: 0.68,
                        cursor: 'grabbing',
                      }
                    : {}),
                } as React.CSSProperties
              }
            >
              {video?.stream && video.camera ? (
                <TrackVideo stream={video.stream} mirrored={video.isLocal} />
              ) : (
                <span className="person-initial">{person.name.slice(0, 1).toUpperCase()}</span>
              )}
              <span className="person-name">{person.id === selfId ? 'You' : person.name}</span>
            </button>
          );
        })}
      {!hidden &&
        media.participants
          .filter((p) => p.screenStream)
          .map((person) => (
            <button
              type="button"
              onClick={() => place(person.id, person.name, 'screen-share')}
              title="Place screen on canvas"
              className="screen-tile"
              key={`screen-${person.id}`}
            >
              <TrackVideo stream={person.screenStream} />
              <span>{person.name}’s screen</span>
            </button>
          ))}
    </section>
  );
}
