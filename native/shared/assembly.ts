import { gamePlacement, overlaps } from './game-layout';

export const gameKinds = [
  'motion',
  'hero',
  'zone',
  'item',
  'clue',
  'goal',
  'meter',
  'roll',
  'event',
] as const;
export type GameKind = (typeof gameKinds)[number];
export const gameTints = ['amber', 'blue', 'rose', 'green', 'violet', 'teal'] as const;
export type GameTint = (typeof gameTints)[number];

// Only room artwork and locally uploaded images may be displayed by game pieces.
export function isGameArt(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\/api\/(?:game-art\/[a-f0-9]{32}\/[a-f0-9]{32}\.(?:webp|png)|assets\/(?:[a-f0-9]{48}\/)?[a-f0-9]{64}\.(?:webp|png|jpg|gif|avif))$/.test(
      value,
    )
  );
}
export type Part = {
  key: string;
  scene: 'standup' | 'crawl' | 'game';
  kind: string;
  title: string;
  body: string;
  label: string;
  owner: string;
  state: string;
  links: string[];
  symbol: string;
  step: number;
  hp: number;
  maxHp: number;
  roll: number;
  sides: number;
  done: boolean;
  url?: string;
  source?: string;
  tint?: GameTint;
  art?: string;
};
import type { TLRecord } from '@tldraw/tlschema';
import type { PresentWidgetShape as Widget } from './tldraw-schema';
import { z } from 'zod';
export const categories = [
  'motion',
  'person',
  'issue',
  'task',
  'goal',
  'event',
  'blocker',
  'decision',
  'map',
  'hero',
  'roll',
  'item',
  'room',
  'npc',
  'zone',
  'clue',
  'meter',
] as const;
const partSchema = z
  .object({
    key: z.string().regex(/^[a-z0-9_-]{1,60}$/),
    scene: z.enum(['standup', 'crawl', 'game']),
    kind: z.enum(categories),
    title: z.string().max(110),
    body: z.string().max(320),
    label: z.string().max(90),
    owner: z.string().max(70),
    state: z.string().max(64),
    links: z.array(z.string().max(60)).max(10),
    symbol: z.string().max(32),
    step: z.number().int().min(1),
    hp: z.number().int().min(0).max(200),
    maxHp: z.number().int().min(0).max(200),
    roll: z.number().int().min(0).max(100),
    sides: z.number().int().min(0).max(100),
    done: z.boolean(),
    url: z.string().max(1000).optional(),
    source: z.string().max(100).optional(),
    tint: z.enum(gameTints).optional(),
    art: z.string().max(200).refine(isGameArt).optional(),
  })
  .refine((p) =>
    p.scene === 'game'
      ? (gameKinds as readonly string[]).includes(p.kind)
      : !['zone', 'clue', 'meter'].includes(p.kind),
  );
const memo = new WeakMap<object, Part>();
export function asPart(s: TLRecord): Part | undefined {
  if (s.typeName !== 'shape' || s.type !== 'present-widget' || s.props.data.capability !== 'assembly') return;
  const data = s.props.data;
  if (!memo.has(data)) {
    const p = partSchema.safeParse(data.part);
    if (!p.success) return;
    memo.set(data, p.data);
  }
  return memo.get(data);
}
export function collection(records: TLRecord[]) {
  return records
    .flatMap((s) => {
      const p = asPart(s);
      return p ? [{ shape: s as Widget, part: p }] : [];
    })
    .sort((a, b) => a.part.step - b.part.step);
}
export type Frame = { x: number; y: number; w: number; h: number; key?: string };
export { overlaps } from './game-layout';
export function placement(p: Part, previous: Part[], occupied: Frame[]): Frame {
  if (p.scene === 'game') return gamePlacement(p, previous, occupied);
  const crawl = p.scene === 'crawl';
  const of = (...kinds: string[]) => previous.filter((n) => kinds.includes(n.kind)).length;
  let x = 0,
    y = 0,
    w = 440,
    h = 186;
  // Pick the shortest available lane without moving any prior piece.
  const free = (x: number, y: number, w: number, h: number) => {
    const output = { x, y, w, h };
    for (const box of [...occupied].sort((a, b) => a.y - b.y))
      if (overlaps(output, box)) output.y = box.y + 18 + box.h;
    return output;
  };
  if (p.kind === 'motion') {
    w = crawl ? 958 : 1812;
    h = crawl ? 120 : 136;
  } else if (!crawl) {
    if (p.kind === 'person') {
      const i = of('person');
      x = (i % 4) * 458;
      y = 156 + Math.floor(i / 4) * 255;
      w = 438;
      h = 235;
    } else {
      if (p.kind === 'task')
        return [0, 612, 1224].map((x) => free(x, 415, 588, 185)).sort((a, b) => a.y - b.y)[0];
      const lane = p.kind === 'issue' || p.kind === 'blocker' ? 1 : 2;
      x = [0, 612, 1224][lane];
      y = 415;
      w = 588;
      h = p.kind === 'issue' ? 231 : p.kind === 'decision' ? 211 : 185;
    }
  } else if (p.kind === 'map') {
    x = 0;
    y = 140;
    w = 958;
    h = 540;
  } else if (p.kind === 'hero') {
    const i = of('hero');
    x = 978 + (i % 2) * 338;
    y = Math.floor(i / 2) * 266;
    w = 319;
    h = 246;
  } else if (p.kind === 'room') {
    const i = of('room');
    x = (i % 3) * 325;
    y = 700 + Math.floor(i / 3) * 190;
    w = 307;
    h = 171;
  } else if (p.kind === 'goal' && !of('goal')) {
    x = 979;
    y = 266;
    w = 656;
    h = 158;
  } else if (p.kind === 'roll') {
    x = 1316;
    y = 444;
    w = 319;
    h = 227;
  } else if (p.kind === 'npc') {
    x = 979;
    y = 444;
    w = 319;
    h = 227;
  } else {
    const xs = p.kind === 'item' ? [979, 1316, 650, 325, 0] : [325, 650, 0, 979, 1316];
    return xs.map((x) => free(x, x < 970 ? 889 : 700, x < 970 ? 307 : 319, 178)).sort((a, b) => a.y - b.y)[0];
  }
  return free(x, y, w, h);
}
