import { useState } from 'react';
import { useCanvasMedia } from '../media/media-context';
import { makeMediaObject } from '../../shared/media-reference';
import { useWidgetRuntime } from './widget-runtime';
import type { RoomObject } from '../../shared/room';

const tour = [
  ['Draw together', 'Choose the pen or press D and draw on the canvas. Hold space to pan.'],
  [
    'Bring in a tool',
    'Open + and choose Classic library. A timer, task board or deck is shared with everyone here.',
  ],
  [
    'Ask PRESENT',
    'Use the bottom composer or right-click the waveform to choose a mic. Start listening, then say “Present, start a timer.”',
  ],
  [
    'Keep a version',
    'From the menu beside the room name choose Version history. Restore an earlier version as a separate room.',
  ],
] as const;

export function ClassicTour() {
  const [index, setIndex] = useState(0);
  return (
    <>
      <small>
        Step {index + 1} of {tour.length}
      </small>
      <h2>{tour[index][0]}</h2>
      <p>{tour[index][1]}</p>
      <div className="instrument-actions">
        <button type="button" disabled={!index} onClick={() => setIndex(index - 1)}>
          Back
        </button>
        <button type="button" onClick={() => setIndex((index + 1) % tour.length)}>
          {index === tour.length - 1 ? 'Start over' : 'Next'}
        </button>
      </div>
    </>
  );
}

export function ClassicMeeting({ kind, place }: { kind: string; place: (widget: RoomObject) => void }) {
  const media = useCanvasMedia();
  const { selfId } = useWidgetRuntime();
  const sharing = kind === 'LivekitScreenShareTile';
  const room = kind === 'LivekitRoomConnector';
  const connected = media?.status === 'connected';
  return (
    <>
      <strong>{connected ? 'Connected to the call' : 'Join the room call'}</strong>
      <small>Joining keeps your devices off until you enable them.</small>
      <div className="instrument-actions">
        {!connected && (
          <button
            type="button"
            disabled={!media?.connect || media?.status === 'connecting'}
            onClick={() => void media?.connect?.()}
          >
            Join call
          </button>
        )}
        {connected && room && (
          <button type="button" onClick={() => media.disconnect?.()}>
            Leave call
          </button>
        )}
        {room && (
          <button
            type="button"
            onClick={() => document.querySelector<HTMLButtonElement>('.dock [data-action="mic"]')?.click()}
          >
            {media?.mic ? 'Mute' : 'Microphone'}
          </button>
        )}
        {(room || !sharing) && (
          <button type="button" onClick={() => void media?.toggleCamera?.()}>
            {media?.camera ? 'Stop camera' : 'Start camera'}
          </button>
        )}
        {(room || sharing) && (
          <button type="button" onClick={() => void media?.toggleScreen?.()}>
            {media?.screen ? 'Stop sharing' : 'Share screen'}
          </button>
        )}
      </div>
      {connected &&
        media.participants.flatMap((person) => {
          const tile = (screen: boolean) => (
            <button
              type="button"
              key={person.id + String(screen)}
              onClick={() =>
                place(
                  makeMediaObject(person.id, person.name, screen ? 'screen-share' : 'participant', selfId, {
                    x: 0,
                    y: 0,
                  }),
                )
              }
            >
              Place {person.name}’s {screen ? 'screen' : 'camera'}
            </button>
          );
          return [
            ...(room || !sharing ? [tile(false)] : []),
            ...((room || sharing) && person.screenStream ? [tile(true)] : []),
          ];
        })}
      {sharing && connected && !media.participants.some((person) => person.screenStream) && (
        <p>No screen is being shared.</p>
      )}
    </>
  );
}
