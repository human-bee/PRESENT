import { useEffect, useRef, useState } from 'react';

const compactQuery = '(max-width: 750px), (pointer: coarse) and (max-width: 1366px), (max-height: 500px) and (max-width: 1024px)';

export function useCompactControls(enabled: boolean) {
  const roomRoot = useRef<HTMLDivElement>(null);
  const [small, setSmall] = useState(() => window.matchMedia(compactQuery).matches);
  useEffect(() => {
    const query = window.matchMedia(compactQuery);
    const update = () => setSmall(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  // On-screen keyboards can shrink the visual viewport without resizing the canvas.
  useEffect(() => {
    const viewport = window.visualViewport;
    const root = roomRoot.current;
    if (!enabled || !small || !viewport || !root) return;
    const update = () => {
      const inset = window.innerHeight - viewport.height - viewport.offsetTop;
      const open = inset > 100 && viewport.scale === 1;
      root.toggleAttribute('data-keyboard-open', open);
      if (open) root.style.setProperty('--keyboard-inset', inset + 'px');
      else root.style.removeProperty('--keyboard-inset');
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
      root.removeAttribute('data-keyboard-open');
      root.style.removeProperty('--keyboard-inset');
    };
  }, [enabled, small]);
  return { compact: enabled && small, roomRoot };
}

