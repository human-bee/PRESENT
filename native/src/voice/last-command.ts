import { commandTraceSchema, type CommandTrace } from '../../shared/dogfood';
import { featureImageSchema } from '../../shared/feature-request';

// One observation per room in this tab. Keep the original session ID for
// evidence, without resuming that session's live developer connection.
export function lastCommandStore(roomId: string, owner: string) {
  const key = 'present:last-command:' + roomId;
  const read = () => {
    try {
      const value = JSON.parse(sessionStorage.getItem(key) ?? 'null');
      if (value?.owner !== owner) return;
      const trace = commandTraceSchema.parse(value.trace);
      return { trace, image: featureImageSchema.safeParse(value.image).data };
    } catch { return; }
  };
  function save(trace: CommandTrace, image: Promise<string | undefined>) {
    try {
      // Commit the text first. A reload during capture or a full storage quota
      // must not leave a previous command paired with the next screenshot.
      sessionStorage.removeItem(key);
      const text = JSON.stringify({ owner, trace });
      sessionStorage.setItem(key, text);
      void image.then(data => {
        if (data && sessionStorage.getItem(key) === text) {
          sessionStorage.setItem(key, JSON.stringify({ owner, trace, image: data }));
        }
      }).catch(() => { /* The written observation remains available. */ });
    } catch { /* Storage can be disabled. The running tab retains its result. */ }
  }
  return { read, save };
}
