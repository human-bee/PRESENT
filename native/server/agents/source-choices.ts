import type { Question } from './choice-judgments';

// Give a closed-choice model the actual source positions, without guessing
// which words are a command, a unit, or a quoted value. Open-ended or
// low-confidence choices fall through to the normal structured room agent.
const segmenter = new Intl.Segmenter(undefined, { granularity: 'word' });
export function sourceChoices(request: string) {
  const parts = Array.from(segmenter.segment(request)).filter((p) => p.segment.trim());
  const options = parts.length <= 32 ? parts : [];
  const positions = new Map(options.map((p, i) => ['p' + i, p]));
  const values = [...new Set(options.map((p) => Number(p.segment)).filter((n) => Number.isFinite(n) && n > 0))];
  const numbers = new Map(values.map((value, i) => ['d' + i, value]));
  const edges = {
    none: 'No single exact span',
    ...Object.fromEntries(options.map((p, i) => ['p' + i, i + 1 + ' ' + p.segment])),
  };
  const boundary = (edge: string): Question => ({
    type: 'choice',
    instructions:
      'If the requested action writes a single verbatim label or note, select the ' +
      edge +
      ' token of its content. Exclude enclosing quotation marks and placement instructions. Choose none when uncertain.',
    criteria: edges,
  });
  return {
    numbers,
    numericChoices: {
      none: 'Missing, conflicting or unsupported',
      ...Object.fromEntries([...numbers].map(([id, n]) => [id, String(n)])),
    },
    textQuestions: options.length ? { first: boundary('first'), last: boundary('last') } : {},
    literal(get: (key: string) => string | null | undefined) {
      const a = positions.get(get('first') ?? ''),
        b = positions.get(get('last') ?? '');
      if (!a || !b || a.index > b.index) return;
      const text = request.slice(a.index, b.index + b.segment.length);
      return text.length <= 1000 ? text : undefined;
    },
  };
}
