import { z } from 'zod';

export const timerAgendaActions = ['set', 'extend', 'shorten', 'transfer', 'next', 'agenda'] as const;
const agendaItemSchema = z
  .object({
    label: z.string().trim().min(1).max(64),
    speaker: z.string().trim().min(1).max(48).optional(),
    seconds: z.number().int().min(1).max(86_400),
  })
  .strict();
export const agendaSchema = z
  .array(agendaItemSchema)
  .min(1)
  .max(8)
  .refine((rows) => agendaDuration(rows) <= 86_400_000, 'Keep the agenda within 24 hours.');
export type AgendaItem = z.infer<typeof agendaItemSchema>;

export function agendaDuration(rows: AgendaItem[]) {
  return rows.reduce((sum, row) => sum + row.seconds * 1000, 0);
}

// The deadline is authoritative. Reopening a room or catching up after sleep
// advances directly to the right turn without writing a stream of tick events.
export function activeTurn(agenda: AgendaItem[] | undefined, remainingMs: number) {
  if (!agenda?.length || remainingMs <= 0) return undefined;
  let start = 0;
  const elapsed = agendaDuration(agenda) - remainingMs;
  for (const [index, item] of agenda.entries()) {
    start += item.seconds * 1000;
    if (elapsed < start) {
      return { ...item, index, remainingMs: start - elapsed };
    }
  }
}
