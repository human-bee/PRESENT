import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ObjectPatch, RoomObject } from '../../shared/room';
import { agendaDuration, type AgendaItem } from '../../shared/timer-agenda';
import {
  editTimer,
  formatRemaining,
  readTimer,
  timerStatus,
  type TimerState,
  type TimerStatus,
} from '../../shared/timer';
import './timer.css';
import { TimerFace } from './timer-face';

type TimerEdit = Parameters<typeof editTimer>[1];
type Props = { object: RoomObject; patch: (value: ObjectPatch) => unknown };
type Draft = { id: string; label: string; speaker: string; seconds: string };

export type FaceProps = {
  title: string;
  timer: TimerState;
  status: TimerStatus;
  items: AgendaItem[];
  turn: number;
  clock: ReactNode;
  controls: ReactNode;
  settings: ReactNode;
  pass: ReactNode;
  transfer: ReactNode;
  apply: (edit: TimerEdit) => void;
  edit: () => void;
};

function AgendaEditor({
  timer,
  save,
  close,
}: {
  timer: TimerState;
  save: (agenda: AgendaItem[]) => void;
  close: () => void;
}) {
  const [source] = useState(timer);
  const [rows, setRows] = useState<Draft[]>(() =>
    (timer.agenda ?? [{ label: 'Focus', seconds: Math.ceil(timer.durationMs / 1000) }]).map((row) => ({
      id: crypto.randomUUID(),
      label: row.label,
      speaker: row.speaker ?? '',
      seconds: String(row.seconds),
    })),
  );
  const change = (i: number, key: Exclude<keyof Draft, 'id'>, value: string) =>
    setRows(rows.map((row, n) => (n === i ? { ...row, [key]: value } : row)));
  const agenda = rows.map(({ label, speaker, seconds }) => ({
    label: label.trim(),
    seconds: Number(seconds),
    ...(speaker.trim() ? { speaker: speaker.trim() } : {}),
  }));
  const total = agendaDuration(agenda);
  const stale = JSON.stringify(source) !== JSON.stringify(timer);
  const invalid =
    agenda.some((row) => !row.label || !Number.isInteger(row.seconds) || row.seconds <= 0) || total > 86_400_000;
  const split = () => {
    const labels = ['Check in', 'Discussion', 'Wrap-up'];
    const seconds = Math.max(3, Math.ceil(timer.durationMs / 1000));
    const edge = Math.max(1, Math.floor(seconds / 4));
    setRows(
      labels.map((label, i) => ({
        id: crypto.randomUUID(),
        label,
        speaker: '',
        seconds: String(i === 1 ? seconds - 2 * edge : edge),
      })),
    );
  };
  return (
    <fieldset
      className="pt-edit"
      aria-label="Agenda changes"
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') close();
      }}
    >
      <div className="pt-edit-top">
        <h3>Edit agenda</h3>
        <button type="button" onClick={split}>
          Split into three
        </button>
      </div>
      <div className="pt-editor-list">
        <div className="pt-fields pt-fields-label">
          <span>#</span>
          <span>Agenda item</span>
          <span>Speaker</span>
          <span>Seconds</span>
        </div>
        {rows.map((row, i) => (
          <div className="pt-fields" key={row.id}>
            <span>{i + 1}</span>
            <input
              aria-label={'Agenda item ' + (i + 1)}
              value={row.label}
              maxLength={64}
              onChange={(e) => change(i, 'label', e.target.value)}
            />
            <input
              aria-label={'Speaker ' + (i + 1)}
              value={row.speaker}
              maxLength={48}
              placeholder="Open floor"
              onChange={(e) => change(i, 'speaker', e.target.value)}
            />
            <input
              aria-label={'Seconds ' + (i + 1)}
              type="number"
              min={1}
              max={86400}
              value={row.seconds}
              onChange={(e) => change(i, 'seconds', e.target.value)}
            />
            <button
              type="button"
              aria-label={'Remove item ' + (i + 1)}
              disabled={rows.length === 1}
              onClick={() => setRows(rows.filter((_, n) => i !== n))}
            >
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="pt-add"
          disabled={rows.length >= 8}
          onClick={() => setRows([...rows, { id: crypto.randomUUID(), label: '', speaker: '', seconds: '60' }])}
        >
          + Add item
        </button>
      </div>
      <div className="pt-edit-bottom">
        <span role="status">
          {stale
            ? 'Timer changed. Reopen the agenda.'
            : invalid
              ? 'Name each item and use whole seconds, up to 24 h total.'
              : formatRemaining(total) + ' total · Save from the first item'}
        </span>
        <button type="button" onClick={close}>
          Cancel
        </button>
        <button type="button" className="pt-primary" disabled={stale || invalid} onClick={() => save(agenda)}>
          Save agenda
        </button>
      </div>
    </fieldset>
  );
}

export function Timer({ object, patch }: Props) {
  const timer = useMemo(() => readTimer(object.data), [object.data]);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  const [, tick] = useState(0);
  const status = timerStatus(timer, Date.now());
  const { running, remainingMs, phase, next } = status;
  // Repaint only while active. No per-tick canvas mutations or network writes.
  useEffect(() => {
    if (!running) return;
    const handle = window.setInterval(() => tick((i) => i + 1), 250);
    return () => window.clearInterval(handle);
  }, [running]);
  useEffect(() => {
    if (!error) return;
    const handle = window.setTimeout(() => setError(''), 3800);
    return () => window.clearTimeout(handle);
  }, [error]);
  const apply = (edit: TimerEdit) => {
    try {
      const data = editTimer(timer, edit, Date.now());
      patch({ data });
      setEditing(false);
      setError('');
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Check this timer.');
    }
  };
  const items = timer.agenda ?? [{ label: 'Focus', seconds: timer.durationMs / 1000 }];
  const turn = phase?.index ?? (remainingMs ? 0 : items.length - 1);
  const clock = (
    <span className="pt-time" role="timer" aria-label={formatRemaining(remainingMs) + ' remaining'}>
      {formatRemaining(remainingMs)}
    </span>
  );
  const controls = (
    <div className="pt-controls">
      <button
        type="button"
        className="pt-primary"
        onClick={() => apply({ command: running ? 'pause' : 'start' })}
      >
        <svg width="15" height="15" viewBox="0 0 18 18" aria-hidden="true">
          <path fill="currentColor" d={running ? 'M3 2h4v14H3zM11 2h4v14h-4z' : 'M4 1L17 9L4 17z'} />
        </svg>
        {running ? 'Pause' : remainingMs ? 'Start' : 'Again'}
      </button>
      <button
        type="button"
        aria-label="Extend timer by 30 seconds"
        onClick={() => apply({ command: 'extend', seconds: 30 })}
      >
        +30s
      </button>
      <button type="button" onClick={() => apply({ command: 'reset' })}>
        <svg
          width="17"
          height="17"
          viewBox="0 0 20 20"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          aria-hidden="true"
        >
          <path d="M3 7A7.5 7.5 0 1 1 3 13M3 1v6h6" />
        </svg>
        Reset
      </button>
    </div>
  );
  const durationChoices = [...new Set([60_000, 300_000, 900_000, 1_500_000, timer.durationMs])].sort(
    (a, b) => a - b,
  );
  const edit = () => setEditing(true);
  const settings = (
    <div className="pt-settings">
      <select
        aria-label="Timer duration"
        title="Set a single countdown and clear this agenda"
        value={timer.durationMs}
        onChange={(event) => {
          const durationMs = Number(event.target.value);
          patch({ data: { durationMs, remainingMs: durationMs, endsAt: null, agenda: [] } });
        }}
      >
        {durationChoices.map((ms) => (
          <option value={ms} key={ms}>
            {ms % 60000 === 0 ? ms / 60000 + ' min' : formatRemaining(ms)}
          </option>
        ))}
      </select>
      <button type="button" onClick={edit}>
        Edit agenda
      </button>
    </div>
  );
  const pass = next ? (
    <button
      type="button"
      className="pt-pass"
      aria-label="Next agenda item"
      title={'Skip to ' + next.label}
      onClick={() => apply({ command: 'next' })}
    >
      <span aria-hidden="true">→</span>
      <span>Pass to {next.speaker || next.label}</span>
    </button>
  ) : null;
  const transfer = next ? (
    <button
      type="button"
      className="pt-transfer"
      aria-label="Transfer 30 seconds from next item"
      disabled={next.seconds <= 30}
      onClick={() => apply({ command: 'transfer', seconds: 30 })}
    >
      <strong>+30s</strong> <span>from {next.label}</span>
    </button>
  ) : null;
  const compact = !editing && (object.w < 445 || object.h < 293);
  const width = compact ? 344 : 760,
    height = compact ? 212 : 450;
  const scale = Math.max(0.05, Math.min((object.w - 2) / width, (object.h - 36) / height));
  const face = {
    title: object.title,
    timer,
    status,
    items,
    turn,
    clock,
    controls,
    settings,
    pass,
    transfer,
    apply,
    edit,
  };
  return (
    <div
      className="pt"
      data-testid="agenda-timer"
      data-running={running}
      data-remaining-ms={remainingMs}
      data-duration-ms={timer.durationMs}
      data-phase-index={turn}
      data-phase-label={items[turn].label}
      data-compact={compact}
    >
      <div className="pt-fit" style={{ width, height, transform: 'translate(-50%,-50%) scale(' + scale + ')' }}>
        {editing ? (
          <AgendaEditor
            timer={timer}
            close={() => setEditing(false)}
            save={(agenda) => apply({ command: 'agenda', agenda })}
          />
        ) : compact ? (
          <div className="pt-small">
            <div>
              {clock}
              {settings}
            </div>
            <div>{controls}</div>
            <div>
              {pass}
              {transfer}
            </div>
          </div>
        ) : (
          <TimerFace {...face} />
        )}
        {error && (
          <div role="alert" className="pt-error">
            {error}
          </div>
        )}
      </div>
    </div>
  );
}
