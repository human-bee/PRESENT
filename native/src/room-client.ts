import { classicShapeUtils } from './tldraw/classic-shapes';
import type { RoomGrant } from '../shared/room-access';
import { privateAssetStore } from './access/assets';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSync } from '@tldraw/sync';
import { atom, createUserId, defaultBindingUtils, defaultShapeUtils, UserRecordType, useValue, type Editor, type TLUser } from 'tldraw';
import type { Operation, Participant, RoomState } from '../shared/room';
import { createRoomProjection } from './tldraw/room-projection';
import { TLDOCUMENT_ID } from '@tldraw/tlschema';
import { getParticipantId } from './identity';
import { PresentWidgetShapeUtil } from './tldraw/PresentWidgetShapeUtil';
import { presentAssetStore } from './tldraw/asset-store';
import { createViewChannel } from './view/viewport';
export { getRoomId, getParticipantId } from './identity';

const shapeUtils = [...defaultShapeUtils, PresentWidgetShapeUtil, ...classicShapeUtils];
const colors = ['#799857', '#ad81ba', '#c5954a', '#6899bc', '#c98598', '#a5a450'];

/** The room view is a projection of the synced tldraw records, never another store. */
export function useRoom(id: string, name: string, grant?: RoomGrant, sharedPreview = false) {
  const [selfId] = useState(() => grant?.userId ?? getParticipantId());
  const privateRoom = Boolean(grant) && !sharedPreview;
  const assets = useMemo(() => privateRoom ? privateAssetStore(id) : presentAssetStore, [id, privateRoom]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [operationError, setOperationError] = useState('');
  const color = colors[parseInt(selfId.slice(0, 8), 16) % colors.length];
  // biome-ignore lint/correctness/useExhaustiveDependencies: Keep the sync identity atom stable; the effect below updates the display name.
  const currentUser = useMemo(() => atom<TLUser>('present-user', UserRecordType.create({ id: createUserId(selfId), name, color })), [selfId, color]);
  useEffect(() => { currentUser.update(user => ({ ...user, name })); }, [currentUser, name]);
  const users = useMemo(() => ({ currentUser }), [currentUser]);
  useEffect(() => { if (editor) editor.updateInstanceState({ isReadonly: grant?.role === 'viewer' }); }, [editor, grant?.role]);
  const [viewChannel] = useState(createViewChannel);
  const sync = useSync({ uri: `${location.protocol === 'https:' ? 'wss:' : 'ws:'}//${location.host}/connect?room=${id}`, users, assets, shapeUtils, bindingUtils: defaultBindingUtils, getUserPresence: viewChannel.getUserPresence });
  const store = sync.store;
  const project = useMemo(() => createRoomProjection(id), [id]);
  const room = useValue('present-room', () => project(store?.query.records('shape').get() ?? [], store?.query.records('asset').get() ?? [], store?.get(TLDOCUMENT_ID)), [project, store]);
  const participants = useValue('present-people', (): Participant[] => {
    const peers = store?.query.records('instance_presence').get() ?? [];
    const byId = new Map<string, Participant>();
    byId.set(selfId, { id: selfId, name, color, kind: 'human' });
    for (const peer of peers) {
      const peerId = peer.userId.replace(/^user:/, '');
      byId.set(peerId, { id: peerId, name: peer.userName, color: peer.color, kind: 'human', cursor: peer.cursor ?? undefined });
    }
    return [...byId.values()];
  }, [store, selfId, name, color]);
  const selected = useValue('present-selection', () => editor?.getSelectedShapeIds().map(id => id.replace(/^shape:/, '')) ?? [], [editor]);
  const viewport = useValue('present-viewport', () => {
    const camera = editor?.getCamera();
    return camera ? { x: camera.x * camera.z, y: camera.y * camera.z, zoom: camera.z } : { x: 0, y: 0, zoom: 1 };
  }, [editor]);
  const perform = useCallback(async (operation: Operation, requestId: string, minimal: boolean): Promise<{ room?: RoomState }> => {
    if (grant?.role === 'viewer') throw new Error('This room is view only.');
    const next = operation.type === 'put' && operation.pageId === undefined && editor ? { ...operation, pageId: editor.getCurrentPageId() } : operation;
    const response = await fetch(`/api/room/${id}/operation`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...(minimal ? { Prefer: 'return=minimal' } : {}) },
      body: JSON.stringify({ operation: next, actor: selfId, requestId }),
    });
    const result = await response.json();
    if (!response.ok) { setOperationError(result.error || 'The room could not save this change.'); throw new Error(result.error); }
    if (result.receipt?.status !== 'committed' || result.receipt.requestId !== requestId) throw new Error('The room did not confirm this change.');
    setOperationError('');
    return result;
  }, [id, selfId, editor, grant?.role]);
  const act = useCallback(async (operation: Operation, requestId: string = crypto.randomUUID()): Promise<RoomState> => {
    const result = await perform(operation, requestId, false);
    if (!result.room) throw new Error('The room returned an incomplete result.');
    return result.room;
  }, [perform]);
  const actWidget = useCallback(async (operation: Operation, requestId: string = crypto.randomUUID()): Promise<void> => {
    await perform(operation, requestId, true);
  }, [perform]);
  return { room, participants, selfId, editor, setEditor, sync, selected, viewport, viewChannel, act, actWidget,
    connected: sync.status === 'synced-remote' && sync.connectionStatus === 'online',
    error: sync.error?.message || operationError };
}
