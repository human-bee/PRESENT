import { z } from 'zod';
import type { JsonObject } from '@tldraw/utils';

export const CROSSING_POLL = {
  question: 'Which crossing should we pilot?',
  options: ['Pedestrian bridge', 'Electric ferry', 'Bicycle bridge'],
};
export const PULSE_POLL = {
  question: 'Where do we go next?',
  options: ['Explore a little', 'Make something', 'Take a breath'],
};
export const POLL_SIZE = { w: 810, h: 558 };
export type PollState = JsonObject & {
  poll: true;
  question: string;
  options: string[];
  closed: boolean;
  endsAt?: number | null;
  version?: number;
};

const normalize = (s: string) => s.trim().normalize('NFKC').toLowerCase().replace(/\s+/g, ' ');
const questionSchema = z.string().trim().min(1).max(180);
const choicesSchema = z
  .array(z.string().trim().min(1).max(64))
  .min(2)
  .max(6)
  .refine(
    (values) => new Set(values.map(normalize)).size === values.length,
    'Each choice needs a different label.',
  );
export const pollCommandSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('vote'), choice: z.string().trim().min(1).max(64) }).strict(),
  z.object({ action: z.enum(['retract', 'close', 'reopen', 'reset']) }).strict(),
  z
    .object({
      action: z.literal('edit'),
      question: questionSchema.optional(),
      options: choicesSchema.optional(),
      minutes: z.number().int().min(1).max(1440).nullable().optional(),
    })
    .strict(),
]);
export type PollCommand = z.infer<typeof pollCommandSchema>;

export function pollState(question = PULSE_POLL.question, options = PULSE_POLL.options): PollState {
  const checked = choicesSchema.safeParse(options);
  if (!checked.success) throw Error('Use 2 to 6 different choices, up to 64 characters each.');
  if (!questionSchema.safeParse(question).success) throw Error('Enter a question up to 180 characters.');
  return { poll: true, question: question.trim(), options: checked.data, closed: false };
}

export function isPollState(raw: unknown): raw is PollState {
  if (!raw || typeof raw !== 'object') return false;
  const s = raw as PollState;
  return (
    s.poll === true &&
    typeof s.closed === 'boolean' &&
    questionSchema.safeParse(s.question).success &&
    choicesSchema.safeParse(s.options).success &&
    (s.endsAt == null || Number.isFinite(s.endsAt)) &&
    (s.version === undefined || Number.isSafeInteger(s.version))
  );
}

export function pollSummary(raw: Record<string, unknown>, now = Date.now()) {
  if (!isPollState(raw)) throw Error('Choose a valid room poll.');
  const counts: number[] = raw.options.map(() => 0);
  let total = 0;
  for (const [k, v] of Object.entries(raw)) {
    if (
      k.startsWith('vote:') &&
      typeof v === 'number' &&
      Number.isInteger(v) &&
      v >= 0 &&
      v < counts.length
    ) {
      counts[v]++;
      total++;
    }
  }
  return {
    question: raw.question,
    options: raw.options,
    counts,
    total,
    closed: raw.closed || (raw.endsAt != null && now >= raw.endsAt),
  };
}

// Resolve the exact label first. Never guess between similar labels.
function optionIndex(options: string[], choice: string) {
  const token = normalize(choice);
  const exact = options.findIndex((x) => normalize(x) === token);
  if (exact >= 0) return exact;
  if (/^[1-6]$/.test(token) && Number(token) <= options.length) return Number(token) - 1;
  const words = token
    .replace(/^(?:the|a|an) /, '')
    .replace(/[.?!]$/, '')
    .trim();
  const matches = options.flatMap((label, i) =>
    words && (' ' + normalize(label) + ' ').includes(' ' + words + ' ') ? [i] : [],
  );
  if (matches.length === 1) return matches[0];
  throw Error('Specify one poll choice by label or number.');
}

// Executed against the latest native state inside the room transaction, for
// both the human controls and delegated voice commands. Voters own one key.
export function pollCommand(
  raw: Record<string, unknown>,
  command: PollCommand,
  participantId: string,
  displayName?: string,
  now = Date.now(),
): PollState {
  if (!isPollState(raw)) throw Error('Choose a valid room poll.');
  const result = pollCommandSchema.safeParse(command);
  if (!result.success) throw Error('Check the question, time and choices. Use 2 to 6 unique options.');
  const cmd = result.data;
  const s: PollState = { ...raw };
  const closed = pollSummary(raw, now).closed;
  if (cmd.action === 'vote' || cmd.action === 'retract') {
    if (closed) throw Error('This poll has closed. Reopen it before voting.');
    if (!participantId.trim() || participantId.length > 100) throw Error('Identify a voter first.');
    const key = 'vote:' + participantId,
      name = 'voter:' + participantId;
    if (cmd.action === 'retract') {
      delete s[key];
      delete s[name];
    } else if (cmd.action === 'vote') {
      s[key] = optionIndex(s.options, cmd.choice);
      if (displayName?.trim()) s[name] = displayName.trim().slice(0, 60);
    }
    return s;
  }
  s.version = (s.version ?? 0) + 1;
  if (cmd.action === 'close' || cmd.action === 'reopen') {
    s.closed = cmd.action === 'close';
    s.endsAt = null;
  } else if (cmd.action === 'reset') {
    for (const k of Object.keys(s)) if (k.startsWith('vote:') || k.startsWith('voter:')) delete s[k];
    s.closed = false;
    s.endsAt = null;
  } else if (cmd.action === 'edit') {
    if (cmd.question !== undefined) s.question = cmd.question;
    if (cmd.options) {
      const newLabels = cmd.options.map(normalize);
      for (const [k, v] of Object.entries(raw)) {
        if (!k.startsWith('vote:') || typeof v !== 'number' || !raw.options[v]) continue;
        const idx = newLabels.indexOf(normalize(raw.options[v]));
        if (idx === -1)
          throw Error('A voted choice cannot be replaced. Keep its label or clear the votes first.');
        s[k] = idx;
      }
      s.options = cmd.options;
    }
    if (cmd.minutes !== undefined) {
      if (closed) throw Error('Reopen the poll before changing its duration.');
      s.endsAt = cmd.minutes == null ? null : now + cmd.minutes * 60000;
    }
  }
  return s;
}
