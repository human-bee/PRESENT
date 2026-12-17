import type { Activity, Claim, Utterance } from '../../shared/activity';

type Entry = { id: string; side: number; claim?: Claim; utterance?: Utterance };
export type Round = {
  id: string;
  entries: Entry[];
  open: boolean;
  at?: number;
};

// Keep the recorded order. Only consecutive replies on different sides share a line.
// Unattributed claims get their own line and never silently become a team's position.
export function hearingRounds(a: Activity) {
  const rounds: Round[] = [];
  const utterances = a.utterances.filter((u) => u.epoch === a.epoch);
  const byId = new Map(utterances.map((u) => [u.id, u]));
  const entries: Entry[] = a.claims
    .filter((c) => c.epoch === a.epoch)
    .map((claim) => ({
      id: claim.id,
      side: a.sides.findIndex((s) => s.id === claim.sideId),
      claim,
      utterance: claim.utteranceId ? byId.get(claim.utteranceId) : undefined,
    }));
  for (const e of entries) {
    const last = rounds.at(-1);
    if (last && !last.open && e.side >= 0 && !last.entries.some((other) => other.side === e.side)) {
      last.entries.push(e);
      last.at ??= e.utterance?.at;
    } else {
      rounds.push({
        id: e.id,
        entries: [e],
        open: e.side < 0,
        at: e.utterance?.at,
      });
    }
  }
  const claimed = new Set(entries.map((e) => e.utterance?.id));
  return { rounds, uncaptured: utterances.filter((u) => !claimed.has(u.id)) };
}
