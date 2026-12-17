import type { AgendaItem } from '../../shared/timer-agenda';

export function Speaker({
  item,
  index,
  active = false,
  size = 44,
}: {
  item: AgendaItem;
  index: number;
  active?: boolean;
  size?: number;
}) {
  const initials = item.speaker
    ?.split(/\s+/)
    .slice(0, 2)
    .map((word) => Array.from(word)[0])
    .join('')
    .toUpperCase();
  const shades = ['#f9c8ab', '#cddcfa', '#dad6a7', '#c5e5db', '#f0d5e6'];
  return (
    <span
      className="pt-badge"
      data-on={active}
      title={item.speaker || item.label}
      style={{ width: size, height: size, color: '#203327', background: shades[index % shades.length] }}
    >
      {initials || index + 1}
    </span>
  );
}

export function Wave({ running }: { running: boolean }) {
  return (
    <span className="pt-wave" aria-hidden="true" data-play={running}>
      {[6, 11, 19, 27, 21, 13, 7].map((height, i) => (
        <i key={height} style={{ height, animationDelay: -0.26 * i + 's' }} />
      ))}
    </span>
  );
}

export function durationLabel(seconds: number) {
  const m = Math.floor(seconds / 60),
    s = Math.floor(seconds % 60);
  return (m ? m + 'm' : '') + (m && s ? ' ' : '') + (s || !m ? s + 's' : '');
}
