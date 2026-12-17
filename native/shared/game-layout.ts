import type { Frame, GameKind, Part } from './assembly';

export const gameSizes: Record<GameKind, Pick<Frame, 'w' | 'h'>> = {
  motion: { w: 922, h: 538 },
  zone: { w: 356, h: 198 },
  hero: { w: 356, h: 216 },
  meter: { w: 344, h: 158 },
  roll: { w: 320, h: 198 },
  item: { w: 312, h: 164 },
  clue: { w: 322, h: 170 },
  event: { w: 326, h: 166 },
  goal: { w: 350, h: 176 },
};

export function overlaps(a: Frame, b: Frame) {
  return a.x + a.w + 9 > b.x && b.x + b.w + 9 > a.x && a.y + a.h + 9 > b.y && b.y + b.h + 9 > a.y;
}
const centerX = (box: Frame) => box.x + box.w / 2;
const centerY = (box: Frame) => box.y + box.h / 2;
const distance = (a: Frame, b: Frame) => Math.hypot(centerX(a) - centerX(b), centerY(a) - centerY(b));
const gutter = 24;

// Treat the existing drawing as fixed terrain. A first piece can start near
// the origin even if a different family already occupies that location.
function unoccupied(seed: Frame, occupied: readonly Frame[]) {
  const box = { ...seed };
  for (const other of [...occupied].sort((a, b) => a.y - b.y)) {
    if (overlaps(box, other)) box.y = other.y + other.h + gutter;
  }
  return box;
}

type Rail = 'north' | 'south' | 'west' | 'east';
const preferred: Record<Exclude<GameKind, 'motion'>, Rail> = {
  zone: 'north',
  hero: 'west',
  item: 'south',
  clue: 'east',
  event: 'south',
  goal: 'east',
  meter: 'east',
  roll: 'south',
};

// Work in native page coordinates so two viewers at different viewport
// widths agree on locations. The camera can fit the cluster independently.
export function gamePlacement(part: Part, previous: readonly Part[], occupied: readonly Frame[]): Frame {
  const records = new Map<string, Frame>();
  for (const f of occupied) if (f.key) records.set(f.key, f);
  // Some clients only supply rectangles. Their aligned arrays are usable
  // only when the record count matches the rectangle count.
  if (previous.length === occupied.length)
    previous.forEach((p, i) => {
      if (!occupied[i].key && !records.has(p.key)) records.set(p.key, occupied[i]);
    });
  const existing = records.get(part.key);
  if (existing && previous.some((p) => p.key === part.key)) return { ...existing };
  const board = previous.find((p) => p.scene === 'game' && p.kind === 'motion');
  // An old caller may pass extra, unrelated rectangles without keys. A
  // uniquely sized illustration remains a useful anchor in that case.
  const unkeyed =
    board && !records.has(board.key)
      ? occupied.filter((b) => !b.key && b.w === gameSizes.motion.w && b.h === gameSizes.motion.h)
      : [];
  const origin = { x: 0, y: 0, ...gameSizes.motion };
  if (part.kind === 'motion') return unoccupied(origin, occupied);
  const anchor =
    (board && records.get(board.key)) ?? (unkeyed.length === 1 ? unkeyed[0] : unoccupied(origin, occupied));
  const kind = part.kind as Exclude<GameKind, 'motion'>;
  const { w, h } = gameSizes[kind] ?? gameSizes.event;
  const rail = preferred[kind] ?? 'south';
  const cx = centerX(anchor),
    cy = centerY(anchor);
  const stepX = gameSizes.hero.w + gutter,
    stepY = gameSizes.hero.h + gutter;
  const columns = Math.max(3, Math.ceil((anchor.w + gutter) / stepX)) + 2;
  const rows = Math.max(2, Math.floor((anchor.h + gutter) / stepY));
  const halfH = Math.max(anchor.h / 2, (rows * stepY - gutter) / 2);
  const links = previous.flatMap((p) => {
    if (p.scene !== 'game' || p.kind === 'motion') return [];
    const target = records.get(p.key);
    if (!target) return [];
    const primary = part.links[0] === p.key;
    if (
      !primary &&
      !part.links.includes(p.key) &&
      !p.links.includes(part.key) &&
      (!part.owner || (part.owner !== p.key && part.owner !== p.title))
    )
      return [];
    return [{ target, weight: primary ? 3 : 1 }];
  });
  let best: Frame | undefined;
  let score = Infinity;
  const consider = (x: number, y: number, r: Rail, offset: number) => {
    const candidate = { x: Math.round(x - w / 2), y: Math.round(y - h / 2), w, h };
    if (overlaps(anchor, candidate) || occupied.some((b) => overlaps(candidate, b))) return;
    let cost = (rail === r ? 0 : 430) + Math.abs(offset) * 92;
    if (links.length) {
      let weight = 0,
        separation = 0;
      for (const link of links) {
        weight += link.weight;
        separation += distance(candidate, link.target) * link.weight;
      }
      cost = cost * 0.52 + separation / weight;
    }
    // Stable rail order breaks ties without introducing random movement.
    if (cost < score) {
      best = candidate;
      score = cost;
    }
  };
  // Fourteen full-size pieces fit around a standard illustration. Additional
  // bands grow outward instead of stretching one long stack below the map.
  for (let band = 0; band < 4 && !best; band++) {
    for (let i = 0; i < columns + 2 * band; i++) {
      const offset = i - (columns + 2 * band - 1) / 2;
      const row = halfH + gutter + h / 2 + band * stepY;
      consider(cx + offset * stepX, cy - row, 'north', offset);
      consider(cx + offset * stepX, cy + row, 'south', offset);
    }
    for (let i = 0; i < rows + 2 * band; i++) {
      const offset = i - (rows + 2 * band - 1) / 2;
      const col = anchor.w / 2 + gutter + w / 2 + band * stepX;
      consider(cx - col, cy + offset * stepY, 'west', offset);
      consider(cx + col, cy + offset * stepY, 'east', offset);
    }
  }
  return best ?? unoccupied({ x: cx - w / 2, y: cy + halfH + gutter, w, h }, occupied);
}
