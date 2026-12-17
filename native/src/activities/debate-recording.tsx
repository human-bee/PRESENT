import { useEffect, useRef, useState } from 'react';
import type { Activity } from '../../shared/activity';

export type AudioCue = { id: string; label: string };
export function recordingCues(a: Activity): AudioCue[] {
  const claims = a.claims.filter((c) => c.epoch === a.epoch);
  const entries = a.utterances.filter((u) => u.epoch === a.epoch);
  return [
    ...claims.map((c, index) => ({
      id: c.id,
      label: `Claim ${index + 1} · v${c.version} · ${c.text.slice(0, 70)}`,
    })),
    ...entries.map((u) => ({
      id: u.id,
      label: `${new Date(u.at).toLocaleTimeString()} · ${u.speakerName} · ${u.text.slice(0, 60)}`,
    })),
  ];
}

export function recordingTime(seconds: number) {
  if (!Number.isFinite(seconds) || seconds < 0) return '–:––';
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;
}

// File, object URL, positions and markers never leave this component. Changing
// recordings or leaving this debate invalidates marks from the previous audio.
export function LocalRecording({ activity, activeId }: { activity: Activity; activeId?: string }) {
  const fileInput = useRef<HTMLInputElement>(null);
  const [file, choose] = useState<File>();
  const [error, report] = useState('');
  return (
    <div className="db-recording" data-loaded={!!file}>
      <input
        ref={fileInput}
        hidden
        type="file"
        aria-label="Choose local recording"
        accept="audio/*"
        onChange={(e) => {
          const next = e.currentTarget.files?.[0];
          e.currentTarget.value = '';
          if (!next) return;
          if (!next.size || !next.type.startsWith('audio/')) {
            report('Choose a playable audio file.');
            return;
          }
          report('');
          choose(next);
        }}
      />
      <button type="button" className="db-load" onClick={() => fileInput.current?.click()}>
        <svg
          width="15"
          height="15"
          viewBox="0 0 20 20"
          role="presentation"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M2 10V9m4 6V5m4 13V2m4 13V5m4 7V8" strokeLinecap="round" />
        </svg>
        {file ? 'Replace audio' : 'Local recording'}
      </button>
      <small title="Nothing is sent to the room. Use headphones if your microphone is open.">
        {file ? 'Only here · use headphones' : 'Only here'}
      </small>
      {file && (
        <>
          <button
            type="button"
            onClick={() => {
              choose(undefined);
              report('');
            }}
            aria-label="Remove recording"
          >
            Remove
          </button>
          <RecordingPlayer file={file} cues={recordingCues(activity)} activeId={activeId} />
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </div>
  );
}

type Mark = { seconds: number; label: string };
function RecordingPlayer({ file, cues, activeId }: { file: File; cues: AudioCue[]; activeId?: string }) {
  const player = useRef<HTMLAudioElement | null>(null);
  const [position, positionAt] = useState(0);
  const [playing, playingNow] = useState(false);
  const [duration, setDuration] = useState(0);
  const [markers, setMarkers] = useState(new Map<string, Mark>());
  const [manual, setManual] = useState<{ id: string; selectedWith: string | undefined }>();
  const [error, report] = useState('');
  const selected =
    cues.find((c) => c.id === (manual?.selectedWith === activeId && manual ? manual.id : activeId)) ?? cues[0];
  const mark = selected && markers.get(selected.id);
  useEffect(() => {
    const audio = new Audio();
    const url = URL.createObjectURL(file);
    player.current = audio;
    setMarkers(new Map());
    setDuration(0);
    positionAt(0);
    playingNow(false);
    report('');
    audio.onplay = () => playingNow(true);
    audio.onpause = () => { positionAt(audio.currentTime); playingNow(false); };
    audio.onended = () => playingNow(false);
    audio.ontimeupdate = () => positionAt(audio.currentTime);
    audio.ondurationchange = () => setDuration(Number.isFinite(audio.duration) ? audio.duration : 0);
    audio.onerror = () => report('This browser cannot play the file. Try MP3 or WAV.');
    audio.preload = 'metadata';
    audio.src = url;
    return () => {
      player.current = null;
      audio.onplay = audio.onpause = audio.onended = audio.ontimeupdate = audio.ondurationchange = audio.onerror = null;
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      URL.revokeObjectURL(url);
    };
  }, [file]);
  function seek(seconds: number) {
    const audio = player.current;
    if (!audio || duration <= 0) return;
    audio.currentTime = Math.max(0, Math.min(duration, seconds));
    positionAt(audio.currentTime);
  }
  function toggle() {
    const audio = player.current;
    if (!audio) return;
    if (!audio.paused) {
      audio.pause(); positionAt(audio.currentTime); playingNow(false);
      return;
    }
    report('');
    void audio.play().catch(() => {
      if (player.current === audio) report('Playback paused. Try again or choose another file.');
    });
  }
  return (
    <section className="db-player" aria-label="Local audio review">
      <button
        type="button"
        className="db-load"
        onClick={toggle}
        aria-label={playing ? 'Pause recording' : 'Play recording'}
      >
        {playing ? 'Pause' : 'Play'}
      </button>
      <output>
        {recordingTime(position)} / {recordingTime(duration)}
      </output>
      <input
        type="range"
        aria-label="Recording position"
        min={0}
        max={duration}
        step={0.01}
        value={position}
        disabled={!duration}
        aria-valuetext={recordingTime(position)}
        onChange={(e) => seek(e.currentTarget.valueAsNumber)}
      />
      {selected && (
        <>
          <select
            value={selected.id}
            aria-label="Recording cue"
            onChange={(e) => setManual({ id: e.currentTarget.value, selectedWith: activeId })}
          >
            {cues.map((c) => (
              <option key={c.id} value={c.id}>
                {markers.has(c.id) ? '◆ ' : ''}
                {c.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            disabled={!duration}
            aria-label="Mark cue"
            onClick={() => {
              const audio = player.current;
              if (audio)
                setMarkers((old) =>
                  new Map(old).set(selected.id, { seconds: audio.currentTime, label: selected.label }),
                );
            }}
          >
            {mark ? 'Update mark' : 'Mark cue'}
          </button>
          {mark && (
            <button
              type="button"
              className="db-load"
              aria-label="Jump to mark"
              title={mark.label}
              onClick={() => seek(mark.seconds)}
            >
              ↶ {recordingTime(mark.seconds)}
              {mark.label !== selected.label ? ' · prior' : ''}
            </button>
          )}
        </>
      )}
      {error && <span role="alert">{error}</span>}
    </section>
  );
}
