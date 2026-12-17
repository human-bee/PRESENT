import { useEffect, useState, useRef } from 'react';
import { useEditor, useValue } from 'tldraw';
import {
  CROSSING_POLL,
  PULSE_POLL,
  pollCommand,
  pollSummary,
  type PollState,
  type PollCommand,
} from '../../../shared/poll';
import type { ObjectPatch } from '../../../shared/room';
import { Ballot, confirmFirst } from './view';
import './poll.css';

type Props = { state: PollState; participantId: string; patch: (p: ObjectPatch) => unknown };
type Voter = { id: string; name: string; self: boolean };
export type BallotProps = {
  question: string;
  options: string[];
  counts: number[];
  total: number;
  voters: Voter[][];
  closed: boolean;
  myVote: number;
  pending: number;
  highlight: number;
  seconds: number | null;
  disabled: boolean;
  cast: (i: number) => void;
  cancel: () => void;
  confirm: () => void;
  edit: () => void;
  act: (cmd: PollCommand) => Promise<boolean>;
};
const initials = (s: string) =>
  s
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((t) => Array.from(t)[0])
    .join('')
    .toUpperCase() || '•';
function avatarHue(id: string) {
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) % 360;
  return h;
}
export function People({ people, limit = 5 }: { people: Voter[]; limit?: number }) {
  const sorted = [...people].sort((a, b) => Number(b.self) - Number(a.self));
  return (
    <span className="ppl" title={people.map((p) => p.name).join(', ')}>
      {sorted.slice(0, limit).map((p) => (
        <span
          key={p.id}
          className={p.self ? 'me' : ''}
          title={p.name}
          role="img"
          aria-label={p.name}
          style={{ background: 'hsl(' + avatarHue(p.id) + ' 58% 83%)' }}
        >
          {initials(p.name)}
        </span>
      ))}
      {people.length > limit && <span>+{people.length - limit}</span>}
    </span>
  );
}

export function optionProps(p: BallotProps, i: number) {
  return {
    type: 'button' as const,
    'aria-label': 'Vote for ' + p.options[i],
    'data-option-index': i,
    'data-votes': p.counts[i],
    disabled: p.closed || p.disabled,
    'aria-pressed': p.myVote === i,
    'data-target': p.highlight === i || p.pending === i,
    onClick: () => p.cast(i),
  };
}

export function route(label: string): number {
  if (/ferry|boat/i.test(label)) return 1;
  if (/bicycl|cycl(e|ing)|bike/i.test(label)) return 2;
  if (/bridge|footpath|walk|pedestrian/i.test(label)) return 0;
  return -1;
}

export function Actions({ p }: { p: BallotProps }) {
  return (
    <div className="poll-actions">
      {!p.closed && p.myVote >= 0 && (
        <button type="button" onClick={() => void p.act({ action: 'retract' })} disabled={p.disabled}>
          Retract vote
        </button>
      )}
      <button type="button" onClick={p.edit} disabled={p.disabled}>
        Edit poll
      </button>
      <button
        type="button"
        className="poll-toggle"
        disabled={p.disabled}
        onClick={() => void p.act({ action: p.closed ? 'reopen' : 'close' })}
      >
        {p.closed ? 'Reopen poll' : 'Close poll'}
      </button>
    </div>
  );
}

export function Status({ p }: { p: BallotProps }) {
  const lead = p.options.filter((_, i) => p.counts[i] === Math.max(...p.counts));
  const outcome = lead.length > 1 ? 'Tie' : lead[0] + ' wins';
  return (
    <div className="poll-status" role="status" aria-live="polite">
      <span className="poll-live">{p.closed ? 'Closed' : 'Live poll'}</span>
      <span>
        {p.total} {p.total === 1 ? 'vote' : 'votes'}
      </span>
      {p.closed && p.total > 0 ? (
        <b title={outcome}>{outcome}</b>
      ) : p.seconds !== null && !p.closed ? (
        <span>
          {Math.floor(p.seconds / 60)}:{String(p.seconds % 60).padStart(2, '0')} left
        </span>
      ) : null}
    </div>
  );
}

const optionSlots = ['first', 'second', 'third', 'fourth', 'fifth', 'sixth'];

function EditPoll({ p, state, onDismiss }: { p: BallotProps; state: PollState; onDismiss: () => void }) {
  const [draft, setDraft] = useState(() => ({
    question: p.question,
    options: p.options,
    version: state.version ?? 0,
  }));
  const [clear, setClear] = useState(false);
  const [duration, setDuration] = useState('');
  const stale = draft.version !== (state.version ?? 0);
  const invalid =
    !draft.question.trim() ||
    draft.options.some((x) => !x.trim()) ||
    new Set(draft.options.map((x) => x.trim().toLowerCase())).size !== draft.options.length;
  return (
    <form
      className="poll-edit"
      onSubmit={async (e) => {
        e.preventDefault();
        if (stale || invalid || p.disabled) return;
        const cmd: PollCommand = {
          action: 'edit',
          question: draft.question,
          options: draft.options,
          ...(duration ? { minutes: Number(duration) || null } : {}),
        };
        if (await p.act(cmd)) onDismiss();
      }}
    >
      <div className="poll-row">
        <h3>Edit poll</h3>
        <div className="poll-actions">
          <button type="button" onClick={() => setDraft({ ...draft, ...PULSE_POLL })}>
            Room pulse
          </button>
          <button type="button" onClick={() => setDraft({ ...draft, ...CROSSING_POLL })}>
            River crossing
          </button>
        </div>
      </div>
      <label>
        Poll question
        <input
          maxLength={180}
          value={draft.question}
          onChange={(e) => setDraft({ ...draft, question: e.target.value })}
        />
      </label>
      <div className="poll-edit-options">
        {draft.options.map((v, i) => (
          <div className="poll-row" key={optionSlots[i]}>
            <span>{String(i + 1).padStart(2, '0')}</span>
            <input
              aria-label={'Option ' + (i + 1)}
              placeholder="Option"
              value={v}
              maxLength={64}
              onChange={(e) =>
                setDraft({ ...draft, options: draft.options.map((s, j) => (i === j ? e.target.value : s)) })
              }
            />
            <button
              type="button"
              aria-label={'Remove option ' + (i + 1)}
              disabled={draft.options.length <= 2}
              onClick={() => setDraft({ ...draft, options: draft.options.filter((_, j) => j !== i) })}
            >
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="poll-row">
        <button
          className="poll-light"
          type="button"
          disabled={draft.options.length >= 6}
          onClick={() => setDraft({ ...draft, options: [...draft.options, ''] })}
        >
          + Add option
        </button>
        {!p.closed && (
          <label>
            Close after{' '}
            <select value={duration} onChange={(e) => setDuration(e.target.value)}>
              <option value="">Keep current setting</option>
              <option value="0">No deadline</option>
              {[1, 2, 5, 10, 12, 15, 20, 30, 60].map((n) => (
                <option value={n} key={n}>
                  {n} min
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      {stale ? (
        <p role="alert">This ballot changed. Cancel and reopen to see the latest version.</p>
      ) : invalid ? (
        <p role="alert">Enter a question and a different label for each choice.</p>
      ) : p.total > 0 ? (
        <p>Votes stay with their labels. Clear votes before replacing a voted choice.</p>
      ) : (
        <p>Each person has one public vote and can change it while the poll is open.</p>
      )}
      <div className="poll-row">
        <div className="poll-actions">
          {p.total > 0 && (
            <button
              className="poll-clear"
              type="button"
              disabled={p.disabled || stale}
              onClick={async () => {
                if (!clear) {
                  setClear(true);
                  return;
                }
                if (await p.act({ action: 'reset' })) onDismiss();
              }}
            >
              {clear ? 'Confirm clear and reopen' : 'Clear votes'}
            </button>
          )}
        </div>
        <div className="poll-actions">
          <button type="button" onClick={onDismiss}>
            Cancel
          </button>
          <button className="poll-toggle" type="submit" disabled={invalid || stale || p.disabled}>
            Save poll
          </button>
        </div>
      </div>
    </form>
  );
}

export function Poll({ state, participantId, patch }: Props) {
  const editor = useEditor();
  const readonly = useValue('poll:readonly', () => editor.getIsReadonly(), [editor]);
  const [now, setNow] = useState(Date.now);
  const [editing, setEditing] = useState(false);
  const [pending, setPending] = useState(-1);
  const [busy, setBusy] = useState(false);
  const [fault, setFault] = useState('');
  const [cursor, setCursor] = useState<{ x: number; y: number; target: number } | null>(null);
  const drag = useRef<{ x: number; y: number; id: number; active: boolean } | null>(null);
  const suppressClick = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: Clear staged votes on any ballot revision, including changed labels.
  useEffect(() => {
    setPending(-1);
    setCursor(null);
    drag.current = null;
    if (state.endsAt == null || state.closed || state.endsAt <= Date.now()) {
      setNow(Date.now());
      return;
    }
    const until = state.endsAt;
    setNow(Date.now());
    const interval = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= until) clearInterval(interval);
    }, 500);
    return () => clearInterval(interval);
  }, [state.version, state.closed, state.endsAt]);
  const summary = pollSummary(state, now);
  const voters: Voter[][] = summary.options.map(() => []);
  for (const [k, v] of Object.entries(state)) {
    if (!k.startsWith('vote:') || typeof v !== 'number' || !voters[v]) continue;
    const id = k.slice(5),
      name = state['voter:' + id],
      self = id === participantId;
    voters[v].push({ id, self, name: typeof name === 'string' && name ? name : self ? 'You' : 'Guest' });
  }
  const mine = state['vote:' + participantId],
    myVote = typeof mine === 'number' && voters[mine] ? mine : -1;
  const displayName = localStorage.getItem('present:name') || 'Guest';
  async function act(cmd: PollCommand) {
    if (busy || readonly) return false;
    setBusy(true);
    setFault('');
    try {
      pollCommand(state, cmd, participantId, displayName);
      await patch({ data: { state: { pollIntent: cmd, version: state.version ?? 0, name: displayName } } });
      setPending(-1);
      return true;
    } catch (error) {
      setFault(error instanceof Error ? error.message : 'Could not save that vote.');
      return false;
    } finally {
      setBusy(false);
    }
  }
  function cast(i: number) {
    if (summary.closed || i < 0 || !state.options[i] || readonly || busy) return;
    if (myVote === i) {
      setPending(-1);
      return;
    }
    if (confirmFirst) setPending(i);
    else void act({ action: 'vote', choice: state.options[i] });
  }
  const p: BallotProps = {
    ...summary,
    voters,
    disabled: busy || readonly,
    myVote,
    pending,
    highlight: cursor?.target ?? -1,
    cast,
    act,
    edit: () => {
      setPending(-1);
      setFault('');
      setEditing(true);
    },
    cancel: () => setPending(-1),
    confirm: () => {
      if (pending >= 0) void act({ action: 'vote', choice: state.options[pending] });
    },
    seconds: state.endsAt != null ? Math.max(0, Math.ceil((state.endsAt - now) / 1000)) : null,
  };
  return (
    <fieldset
      className="poll-widget"
      style={{ padding: 0, border: 0, margin: 0, minWidth: 0, minHeight: 0, width: '100%', height: '100%' }}
      aria-label={p.question}
      data-testid="poll"
      data-closed={p.closed}
      data-question={p.question}
      data-total={p.total}
      onTouchStart={(e) => editor.markEventAsHandled(e)}
      onTouchEnd={(e) => editor.markEventAsHandled(e)}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === 'Escape') {
          setFault('');
          setEditing(false);
          setPending(-1);
        }
      }}
      onPointerDown={(e) => {
        suppressClick.current = false;
        if (
          !e.isPrimary ||
          e.button !== 0 ||
          p.disabled ||
          p.closed ||
          !(e.target as Element).closest('[data-option-index],.poll-drag')
        )
          return;
        drag.current = { x: e.clientX, y: e.clientY, id: e.pointerId, active: false };
      }}
      onPointerMove={(e) => {
        const from = drag.current;
        if (!from || e.pointerId !== from.id || !e.buttons) return;
        if (!from.active && Math.hypot(from.x - e.clientX, from.y - e.clientY) < 6) return;
        if (!from.active) {
          e.currentTarget.setPointerCapture(e.pointerId);
          from.active = true;
        }
        const r = e.currentTarget.getBoundingClientRect();
        const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-option-index]');
        setCursor({
          x: ((e.clientX - r.left) / r.width) * 100,
          y: ((e.clientY - r.top) / r.height) * 100,
          target: el && e.currentTarget.contains(el) ? Number(el.getAttribute('data-option-index')) : -1,
        });
      }}
      onPointerUp={(e) => {
        if (drag.current?.active) {
          const el = document.elementFromPoint(e.clientX, e.clientY)?.closest('[data-option-index]');
          if (el && e.currentTarget.contains(el)) cast(Number(el.getAttribute('data-option-index')));
          suppressClick.current = true;
        }
        setCursor(null);
        drag.current = null;
      }}
      onClickCapture={(e) => {
        if (suppressClick.current && e.detail) {
          e.preventDefault();
          e.stopPropagation();
          suppressClick.current = false;
        }
      }}
      onPointerCancel={() => {
        drag.current = null;
        setCursor(null);
      }}
      onPointerLeave={() => {
        if (!drag.current?.active) drag.current = null;
      }}
    >
      {editing ? (
        <EditPoll
          state={state}
          p={p}
          onDismiss={() => {
            setFault('');
            setEditing(false);
          }}
        />
      ) : (
        <Ballot {...p} />
      )}
      {cursor && (
        <span className="poll-ghost" style={{ left: cursor.x + '%', top: cursor.y + '%' }}>
          {initials(displayName)}
        </span>
      )}
      {fault && (
        <button type="button" className="poll-fault" onClick={() => setFault('')}>
          {fault} ×
        </button>
      )}
    </fieldset>
  );
}
