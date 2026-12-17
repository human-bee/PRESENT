let signedParticipant: string | undefined;
export function setSignedParticipant(id: string | undefined) { signedParticipant = id; }
const MEMBER_STORAGE_KEY = 'present:member-id';
let fallbackMemberId: string | undefined;

export function getParticipantId(storage?: Pick<Storage, 'getItem' | 'setItem'>): string {
  if (signedParticipant) return signedParticipant;
  try {
    const target = storage ?? sessionStorage;
    const saved = target.getItem(MEMBER_STORAGE_KEY);
    if (saved && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(saved)) return saved;
    const id = crypto.randomUUID();
    target.setItem(MEMBER_STORAGE_KEY, id);
    return id;
  } catch { fallbackMemberId ??= crypto.randomUUID(); return fallbackMemberId; }
}

let privateRoom: URL | undefined;
export function setPrivateRoom(value?: string) {
  privateRoom = value ? new URL(value) : undefined;
}
export function roomUrl(roomId: string) {
  const path = '/r/' + roomId;
  return new URL(path, privateRoom?.pathname === path ? privateRoom.origin : location.origin);
}
function newRoomId() {
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
}
export function getRoomId() {
  const url = new URL(location.href);
  const match = url.pathname.match(/^\/r\/([a-f0-9]{24,64})$/);
  const id = match?.[1] ?? newRoomId();
  url.pathname = '/r/' + id;
  // Keep old bookmarks on their original document, including shape deep links.
  if (['classic', 'roomos', 'compare'].includes(url.searchParams.get('view') ?? '')) url.searchParams.delete('view');
  if (['classic', 'roomos'].includes(url.searchParams.get('pane') ?? '')) url.searchParams.delete('pane');
  if (url.href !== location.href) history.replaceState(history.state, '', url);
  return id;
}

export function navigateToRoom(id?: string) {
  // “A fresh room” must not go through a configured home-room redirect.
  location.assign(id ? roomUrl(id).href : privateRoom ? '/r/' + newRoomId() : '/');
}
