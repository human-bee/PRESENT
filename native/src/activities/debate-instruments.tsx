import { useState } from 'react';
import type { Activity, Claim } from '../../shared/activity';
import { TrackVideo } from '../media/media-elements';
import { useCanvasMedia } from '../media/media-context';
import type { Send } from './activity-api';

export type DebateProps = {
  a: Activity;
  name: string;
  selfId: string;
  send: Send;
};
type Side = Activity['sides'][number];

export function journey(a: Activity) {
  return (
    a.crossing ??
    (/\b(footbridge|river|ferry|ferries|crossing)\b/i.test([a.topic, ...a.claims.map((c) => c.text)].join(' '))
      ? { walk: 4, ride: 2, wait: 3 }
      : null)
  );
}

export function sourceFor(c: Claim) {
  const participant = c.manualSources
    ?.slice()
    .reverse()
    .find((source) => source.version === c.version);
  if (participant) return { url: participant.url, text: participant.quote };
  const source = c.evidence?.question === c.text ? c.evidence.sources[0] : null;
  return source ? { url: source.url, text: source.title } : null;
}

export function author(a: Activity, c: Claim) {
  return (
    a.seats.find((s) => s.actor === c.speakerId)?.name ??
    a.utterances.find((u) => u.id === c.utteranceId)?.speakerName ??
    a.sides.find((s) => s.id === c.sideId)?.name ??
    'Open floor'
  );
}

// Jump within this activity only. A room may show other debates on other pages.
export function review(from: HTMLElement, c?: Claim, action: 'edit' | 'evidence' | 'read' = 'read', side?: Side) {
  const root = from.closest('.debate-floor');
  if (!root) return;
  const target = c
    ? Array.from(root.querySelectorAll<HTMLElement>('[data-claim-id]')).find((el) => el.dataset.claimId === c.id)
    : root.querySelector<HTMLElement>('.debate-scorecard');
  if (!target) return;
  if (!c && side) {
    const select = target.querySelector<HTMLSelectElement>('[name=side]');
    if (select) select.value = side.id;
  }
  if (c && action === 'edit' && !target.querySelector('.claim-correction')) {
    target.querySelector<HTMLButtonElement>('[data-correct]')?.click();
  }
  if (c && action === 'evidence') {
    const details = target.querySelector<HTMLDetailsElement>('.claim-source-controls');
    if (details) details.open = true;
  }
  requestAnimationFrame(() => {
    const focus = !c
      ? 'input[name=claim]'
      : action === 'edit'
        ? 'textarea[name=text]'
        : action === 'evidence'
          ? 'input[name=url]'
          : '[data-correct]';
    target.querySelector<HTMLElement>(focus)?.focus({ preventScroll: true });
    target.scrollIntoView({ block: 'start', inline: 'nearest' });
  });
}

export function Speaker({ ctx: { a, selfId, send, name }, side }: { ctx: DebateProps; side: Side }) {
  const media = useCanvasMedia();
  const members = a.seats.filter((s) => s.sideId === side.id);
  const member = members.find((s) => media?.participants.some((p) => p.id === s.actor && p.speaking)) ?? members[0];
  const p = member && media?.participants.find((item) => item.id === member.actor);
  const mine = members.some((m) => m.actor === selfId);
  const action = mine ? 'Leave' : 'Join';
  const label = member?.name ?? side.name;
  return (
    <button
      type="button"
      aria-label={`${action} ${side.name}`}
      className="db-speaker"
      title={`${action} ${side.name}`}
      data-speaking={p?.speaking}
      aria-pressed={mine}
      onClick={() => void send({ type: 'seat', sideId: mine ? null : side.id, name })}
    >
      <span className="db-portrait">
        {p?.stream && p.camera ? (
          <TrackVideo stream={p.stream} mirrored={p.isLocal} />
        ) : (
          <span>{label.trim().slice(0, 1).toUpperCase()}</span>
        )}
      </span>
      <span className="db-person">
        {label}
        {members.length > 1 ? ` +${members.length - 1}` : ''}
      </span>
      <small>{mine ? `✓ ${side.name}` : `Join ${side.name}`}</small>
    </button>
  );
}

export function Score({ side, send }: { side: Side; send: Send }) {
  const value = side.manualScore ?? 0;
  const [saving, setSaving] = useState(false);
  async function change(delta: number) {
    if (saving) return;
    setSaving(true);
    try {
      await send({ type: 'score', sideId: side.id, value: value + delta });
    } finally {
      setSaving(false);
    }
  }
  return (
    <div className="db-score">
      <button
        type="button"
        aria-label={`Subtract a point from ${side.name}`}
        disabled={saving || value === 0}
        onClick={() => void change(-1)}
      >
        −
      </button>
      <output aria-label={`${side.name} score`}>{value}</output>
      <button
        type="button"
        aria-label={`Add a point to ${side.name}`}
        disabled={saving || value >= 100}
        onClick={() => void change(1)}
      >
        +
      </button>
    </div>
  );
}

export function Clock({ at }: { at: number }) {
  return (
    <time dateTime={new Date(at).toISOString()}>
      {new Date(at).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      })}
    </time>
  );
}

export function stageState(a: Activity, edition: string) {
  return {
    'data-debate-edition': edition,
    'data-for-score': a.sides[0].manualScore ?? 0,
    'data-against-score': a.sides[1].manualScore ?? 0,
    'data-claims': a.claims.length,
    'data-disputed': a.claims.filter((c) => c.review === 'disputed').length,
  };
}

export function currentClaim(a: Activity) {
  const newest = a.claims.at(-1);
  const edited = a.claims.reduce<Claim | undefined>(
    (best, c) => ((best?.corrections.at(-1)?.at ?? 0) < (c.corrections.at(-1)?.at ?? 0) ? c : best),
    undefined,
  );
  return a.events.at(-1)?.text.match(/^(correct|review):/) && edited ? edited : newest;
}

export function ReviewLabel({ c }: { c: Claim }) {
  return (
    <span className="db-review" data-state={c.review}>
      {c.review} · v{c.version}
      {c.evidenceVerification?.version === c.version ? ' · checked' : ''}
    </span>
  );
}
