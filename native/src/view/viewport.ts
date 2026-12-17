import type { Editor, TLShape, TLShapeId, TLStore, TLUser } from 'tldraw';
import { atom } from '@tldraw/state';
import { getDefaultUserPresence, isShapeId } from '@tldraw/tlschema';

import { viewportCorners } from '../../shared/native-controls';

export const corners = viewportCorners;
export type Corner = typeof corners[number];
// Free pins use their center as a fraction of the visible view, independent
// of page zoom, scroll and the presenter's screen size.
export type PinPosition = { corner: Corner } | { corner: 'free'; x: number; y: number };
export type Pin = { id: TLShapeId; width?: number } & PinPosition;
type PinCommands = {
  pin?: (ids: TLShapeId[], position: PinPosition | 'pick') => void;
  manage(): void;
};
export const cornerLabel = (corner: Corner) => corner[0].toUpperCase() + corner.slice(1).replace('-', ' ');

export function pinPosition(x: number, y: number, free: boolean): PinPosition {
  if (free) return { corner: 'free', x: Math.max(0, Math.min(1, x)), y: Math.max(0, Math.min(1, y)) };
  return { corner: corners[(y < .5 ? 0 : 2) + (x < .5 ? 0 : 1)] };
}
export type PinMode = 'full' | 'mini' | 'hidden';
export const pinWidth = (width: number) => Math.min(720, Math.max(64, Math.round(width)));
export type ViewPin = Pin & { kind?: string; resize(width?: number): void; mode: PinMode; title: string; changeMode(mode: PinMode): void; move(position: PinPosition): void; unpin?: () => void };
export type Presentation = { token: string; pins: Pin[] };
export const pinLimit = 8;

export function readPins(raw: unknown): Pin[] {
  const pins: Pin[] = [];
  if (!Array.isArray(raw)) return pins;
  for (const item of raw.slice(0, pinLimit)) {
    if (!item || typeof item.id !== 'string' || !isShapeId(item.id) || pins.some(pin => pin.id === item.id)) continue;
    const size = Number.isFinite(item.width) ? { width: pinWidth(item.width) } : {};
    if (corners.includes(item.corner)) pins.push({ id: item.id, ...size, corner: item.corner });
    else if (item.corner === 'free' && [item.x, item.y].every(n => Number.isFinite(n) && n >= 0 && n <= 1)) {
      pins.push({ id: item.id, ...size, corner: 'free', x: item.x, y: item.y });
    }
  }
  return pins;
}

export function readPresentation(raw: unknown): Presentation | undefined {
  if (!raw || typeof raw !== 'object' || !('token' in raw) || typeof raw.token !== 'string'
    || !/^[\w-]{1,64}$/.test(raw.token) || !('pins' in raw)) return;
  return { token: raw.token, pins: readPins(raw.pins) };
}

export function pinTitle(shape: TLShape) {
  if (shape.type === 'present-widget') return shape.props.title || shape.props.kind;
  if (shape.type === 'custom' && shape.props.name === 'FeatureRequests') return 'Feature requests';
  if (shape.type === 'custom' && shape.props.name === 'FeatureRequestItem') return 'Feature request';
  if ('name' in shape.props && typeof shape.props.name === 'string' && shape.props.name) return shape.props.name;
  return ({ geo: 'Shape', draw: 'Drawing', custom: 'Custom shape' } as Record<string, string>)[shape.type]
    ?? shape.type[0].toUpperCase() + shape.type.slice(1);
}

// Only share a live invitation and shape references. Local visibility, followers'
// zoom and the saved pin layout never enter the room document or its undo stack.
export function createViewChannel() {
  const broadcast = atom<Presentation | null>('present-broadcast', null);
  const pins = atom<ViewPin[]>('viewport-pins', []);
  return {
    broadcast, pins,
    commands: atom<PinCommands | null>('pin controls', null),
    placing: atom<TLShapeId | null>('pin placement', null),
    getShapeVisibility(shape: TLShape, editor: Editor) {
      if(shape.type==='custom' && shape.props.name==='CodexAttachment'){
        const boardId = shape.props.state?.boardId;
        if(typeof boardId==='string'&&isShapeId(boardId)&&editor.getShape(boardId)?.meta.attachmentsFolded===true)return 'hidden' as const;
      }
      if (shape.type === 'custom' && shape.props.name === 'FeatureRequestItem') {
        const boardId = shape.props.state?.boardId;
        if (typeof boardId === 'string' && isShapeId(boardId) && editor.getShape(boardId)?.meta.requestConstellation === false) return 'hidden' as const;
      }
      return pins.get().some(pin => pin.id === shape.id) ? 'hidden' as const : 'inherit' as const;
    },
    getUserPresence(store: TLStore, user: TLUser) {
      const base = getDefaultUserPresence(store, user), live = broadcast.get();
      return base && live ? { ...base, meta: { presentView: live } } : base;
    },
  };
}
export type ViewChannel = ReturnType<typeof createViewChannel>;

export function readViewportPins(channel?: ViewChannel) {
  return channel?.pins.get().map(({ id, title, corner, mode, width, kind }) => ({ id, title, corner, mode, kind, ...(width && { width }) })) ?? [];
}

type Size = { w: number; h: number };
type Camera = { x: number; y: number; z: number };

// Preserve the page point at the center of the driver's viewport, even when
// fitting a landscape presentation inside a portrait viewport or at a zoom limit.
export function followCamera(camera: Camera, screen: Size, ours: Size, zoom: number, min: number, max: number) {
  if (![camera.x, camera.y, camera.z, screen.w, screen.h, ours.w, ours.h, zoom].every(Number.isFinite)
    || Math.min(camera.z, screen.w, screen.h, ours.w, ours.h, zoom) <= 0) return;
  const z = Math.min(max, Math.max(min, camera.z * Math.min(ours.w / screen.w, ours.h / screen.h) * zoom));
  const x = camera.x - screen.w / (2 * camera.z) + ours.w / (2 * z);
  const y = camera.y - screen.h / (2 * camera.z) + ours.h / (2 * z);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y, z } : undefined;
}
