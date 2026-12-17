// Index bits encode right and bottom. Fill a corner from the edge inward.
export function cornerRects(ids: string[], places: Map<string, number>, width: number, height: number) {
  const groups: string[][] = [[], [], [], []];
  ids.forEach((id, i) => groups[places.get(id) ?? i % 4].push(id));
  const result = new Map<string, { left: number; top: number; width: number; height: number }>();
  const pad = Math.min(18, width * 0.03);
  const top = Math.min(170, height * 0.19),
    bottom = Math.min(163, height * 0.19);
  const maxW = width / 2 - pad - 6,
    maxH = height / 2 - Math.max(top, bottom) - 5;
  groups.forEach((group, corner) => {
    if (!group.length) return;
    let cols = 1,
      w = 0;
    for (let c = 1; c <= group.length; c++) {
      const rows = Math.ceil(group.length / c);
      const size = Math.min(240, width * 0.22, (maxW + 10) / c - 10, ((maxH + 22) / rows - 22) * 1.5);
      if (size > w) {
        cols = c;
        w = size;
      }
    }
    const h = w / 1.5;
    group.forEach((id, i) => {
      const dx = pad + (i % cols) * (w + 10),
        dy = Math.floor(i / cols) * (h + 22);
      result.set(id, {
        left: corner & 1 ? width - dx - w : dx,
        top: corner & 2 ? height - bottom - dy - h : top + dy,
        width: w,
        height: h,
      });
    });
  });
  return result;
}
