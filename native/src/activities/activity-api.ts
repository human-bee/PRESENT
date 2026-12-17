import { useRef, useState } from 'react';
import type { Editor } from 'tldraw';
import { ACTIVITY_STAGE_SIZE, type ActivityCommand, type ActivityKind } from '../../shared/activity';
import { findOpenPosition } from '../tldraw/placement';
export type Send = (command: ActivityCommand) => Promise<boolean>;
export async function post(path: string, body: unknown) {
  const response = await fetch(`/api/activity/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error ?? 'The room could not save that.');
  return result;
}
export function launchActivity(editor: Editor, roomId: string, actor: string, kind: ActivityKind) {
  const viewport = editor.getViewportPageBounds();
  const occupied = editor.getCurrentPageShapes().flatMap(shape => {
    const bounds = editor.getShapePageBounds(shape);
    return bounds ? [bounds] : [];
  });
  const position = findOpenPosition({ x: viewport.x + 100, y: viewport.y + 100, ...ACTIVITY_STAGE_SIZE }, occupied);
  return post('launch', { roomId, actor, kind, requestId: crypto.randomUUID(), pageId: editor.getCurrentPageId(), position });
}
export function openActivity(id: string) {
  window.dispatchEvent(new CustomEvent<string>('present:open-activity', { detail: id }));
}
export function useActions(roomId: string, activityId: string, actor: string) {
  const [error, setError] = useState('');
  const attempts = useRef(new Map<string, string>());
  const send = async (command: ActivityCommand) => {
    const key = JSON.stringify(command),
      requestId = attempts.current.get(key) ?? crypto.randomUUID();
    attempts.current.set(key, requestId);
    setError('');
    try {
      await post('action', { roomId, activityId, actor, requestId, command });
      attempts.current.delete(key);
      return true;
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The room could not save that.');
      return false;
    }
  };
  return { send, error };
}
