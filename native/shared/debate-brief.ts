import { z } from 'zod';
import { safeEvidenceUrl } from './evidence';
const line = (n: number) => z.string().trim().min(1).max(n);
export const debateBriefSchema = z
  .object({
    title: line(96),
    summary: line(300),
    query: line(240),
    createdAt: z.number().min(0).max(8640000000000000),
    elapsedMs: z.number(),
    activityId: line(120),
    claimId: line(150),
    sources: z
      .array(
        z.object({
          clip: z
            .object({
              snippet: z.string().max(600),
              crop: z
                .string()
                .regex(/^\/api\/assets\/(?:[a-f0-9]{48}\/)?[a-f0-9]{64}\.(webp|png|jpg)$/)
                .optional(),
              method: line(80),
              locator: z.string().max(260).optional(),
            })
            .optional(),
          title: line(200),
          publisher: line(96),
          date: z.string().max(40),
          url: z.string().refine((s) => !!safeEvidenceUrl(s)),
          kind: z.enum(['primary', 'news']),
        }),
      )
      .min(1)
      .max(6),
    comparisons: z
      .array(
        z.object({
          heading: line(65),
          status: line(60),
          scope: line(160),
          mechanism: line(170),
          tradeoff: line(170),
          source: z.number().int().min(0).max(5),
        }),
      )
      .min(1)
      .max(2),
  })
  .refine((x) => x.comparisons.every((c) => x.sources[c.source]));
export type DebateBrief = z.infer<typeof debateBriefSchema>;

// A generated headline can imply that pending provisions already apply.
// When an explicit future start appears, lead with the dated statuses instead.
export function datedBriefSummary(brief: Pick<DebateBrief, 'summary' | 'createdAt' | 'comparisons'>) {
  const day = new Date(brief.createdAt).toISOString().slice(0, 10);
  const upcoming = brief.comparisons.some(({ status }) => {
    const raw = status.match(
      /\b(?:starts?|effective|takes effect|begins?|applies from)\s+(?:on\s+)?(\d{4}-\d{2}-\d{2}|[a-z]{3,9}\.?\s+\d{1,2},?\s+\d{4})/i,
    )?.[1];
    if (!raw) return false;
    const start = Date.parse(raw.replace('.', '') + ' UTC');
    return Number.isFinite(start) && new Date(start).toISOString().slice(0, 10) > day;
  });
  return upcoming
    ? brief.comparisons.map((c) => c.heading + ' · ' + c.status).join('   /   ')
    : brief.summary;
}

// Only chart exact, single elapsed-time windows from two primary-linked
// mechanisms. Business days, ranges and competing exceptions are not ratios.
export function deadlineScale(brief: DebateBrief) {
  if (brief.comparisons.length !== 2) return null;
  const parsed = brief.comparisons.map((item) => {
    const { mechanism, source } = item;
    if (brief.sources[source]?.kind !== 'primary') return null;
    const match = /\bwithin\s+(\d{1,4})\s*(hours?|hrs?|h|days?|minutes?|mins?)\b/i.exec(mechanism);
    if (
      !match ||
      /business|working days?|except|unless|rather than|waived|no duty|no longer/i.test(mechanism) ||
      (mechanism.match(/\d+\s*(?:hours?|hrs?|h|days?|minutes?|mins?)\b/gi)?.length ?? 0) !== 1
    )
      return null;
    const n = Number(match[1]),
      unit = match[2].toLowerCase().slice(0, 1);
    if (!n) return null;
    return {
      minutes: n * (unit === 'd' ? 1440 : unit === 'h' ? 60 : 1),
      label: n + ' ' + { d: 'day', m: 'minute', h: 'hour' }[unit] + (n === 1 ? '' : 's'),
    };
  });
  const [a, b] = parsed;
  if (!a || !b) return null;
  const max = Math.max(a.minutes, b.minutes);
  return [a, b].map(({ label, minutes }) => ({ label, percent: (100 * minutes) / max }));
}
