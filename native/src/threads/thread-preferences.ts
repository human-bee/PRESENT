import type { ThreadControls, ThreadOptions } from '../../shared/thread-controls';
const normalized = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
export function resolvePreferences(
  controls: ThreadControls,
  current: string | undefined,
  patch: Partial<ThreadOptions>,
) {
  const options = { ...controls.options, ...patch };
  if (patch.model) {
    const name = normalized(patch.model);
    if (['followthread', 'threaddefault', 'default'].includes(name)) delete options.model;
    else {
      const matches = controls.models.filter((m) => [m.id, m.label].some((n) => normalized(n) === name));
      const candidates = matches.length
        ? matches
        : controls.models.filter((m) => ['sol', 'luna', 'astra'].includes(name) && normalized(m.id).endsWith(name));
      if (candidates.length !== 1) throw Error('Choose one available model from this thread’s settings.');
      options.model = candidates[0].id;
    }
  }
  const model = controls.models.find((m) => m.id === (options.model ?? current));
  if (patch.speed) {
    const speed = normalized(patch.speed);
    if (speed === 'codexdefault') delete options.speed;
    else if (['default', 'standard'].includes(speed)) options.speed = 'default';
    else {
      const match = model?.speeds.find(
        (t) => [t.id, t.name].some((n) => normalized(n) === speed) || (speed === 'fast' && t.id === 'priority'),
      );
      if (!match) throw Error('This model does not offer that speed. Check the available speeds in settings.');
      options.speed = match.id;
    }
  }
  if (patch.effort) {
    const value = normalized(patch.effort);
    if (['default', 'codexdefault'].includes(value)) delete options.effort;
    else
      options.effort =
        model?.efforts.find((e) => normalized(e) === value) ?? (value === 'extrahigh' ? 'xhigh' : patch.effort);
  }
  return options;
}
