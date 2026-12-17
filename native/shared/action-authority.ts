import { voiceCanvasSchema, type RoomCall } from './voice-canvas';
import { privateViewActions } from './thread-actions';

export function conversationCall(a: RoomCall) {
  return ['workspace', 'saved_request', 'followup'].includes(a.action) || (a.action === 'look' && !!a.threadCommand);
}
export function inspectOnly(a: RoomCall) {
  if (a.action === 'look')
    return (
      !a.threadCommand ||
      [...privateViewActions, 'inspect', 'settings', 'held', 'queueList'].some((c) => c === a.threadCommand)
    );
  if (a.action === 'timer') return a.timerCommand === 'status';
  if (a.action === 'feature_request')
    return ['list', 'retest', 'report', 'search', 'verify'].includes(a.featureMode ?? '');
  return ['read_selection', 'read_room', 'recall_room', 'apps'].includes(a.action);
}
export function validateRoomCall(raw: unknown): RoomCall {
  const a = voiceCanvasSchema.parse(raw);
  for (const [field, action] of [
    ['threadCommand', 'look'],
    ['delivery', 'followup'],
    ['featureMode', 'feature_request'],
    ['draftCommand', 'saved_request'],
    ['workspaceCommand', 'workspace'],
  ] as const) {
    if (a[field] && a.action !== action) throw Error('Conflicting operations. Choose a single action.');
    if (a.action === action && !a[field] && action !== 'look') throw Error('Supply the operation for ' + action + '.');
  }
  if (a.featureMode === 'send' && (a.requests?.length ?? 0) > 1)
    throw Error('Use the batch action to send multiple requests.');
  if (a.action === 'followup' && (a.requests || a.featureRoute || a.featureRoutes))
    throw Error('Use one follow-up and an exact thread.');
  if (a.bodySource && a.action !== 'followup') throw Error('Only follow-ups accept a body source.');
  if (a.settings && a.threadCommand !== 'configure') throw Error('Settings require the configure action.');
  if (a.share && a.workspaceCommand !== 'web') throw Error('Sharing requires a web result.');
  return a;
}
// Identity comes from the active input device. The agent chooses the tool.
export function requiresPersonalMic(a: RoomCall) {
  return (
    conversationCall(a) ||
    a.action === 'codex_app' ||
    a.action === 'remove' ||
    (a.action === 'feature_request' && ['send', 'batch', 'send_report', 'discard'].includes(a.featureMode ?? ''))
  );
}
