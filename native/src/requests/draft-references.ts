import { TLDOCUMENT_ID, type Editor } from 'tldraw';
import { prefix, readRow, REQUEST_BOARD, type SharedRequest } from '../../shared/room-data';
import type { Drafts, FeatureDraft } from './use-feature-requests';

// Keep ownership and any genuinely private payload separate. A room member
// cannot make text sendable by creating a shared record with someone else's id.
type Link = Pick<FeatureDraft, 'id' | 'sessionId' | 'boardId'> & { ref: true };
type Disk = { entries: (FeatureDraft | Link)[]; active?: string };
function linkable(entry: FeatureDraft) {
  return !!entry.boardId && !!entry.text && (entry.status === 'open' || entry.status === 'saved') &&
    !entry.destination && !entry.receipt && !entry.preview && !entry.evidence && !entry.trace &&
    !entry.error && !entry.codexSubmissionId && !entry.approvalPending && !entry.attachmentId;
}

function source(editor: Editor, entry: Link | FeatureDraft) {
  const board = entry.boardId && editor.getShape(entry.boardId);
  const key = prefix + entry.id;
  if (!board || board.type !== 'custom' || board.props.name !== REQUEST_BOARD || board.meta[key] !== true) return;
  return editor.store.get(TLDOCUMENT_ID)?.meta[key];
}

function resolve(entry: Link, row?: SharedRequest): FeatureDraft | undefined {
  if (!row || (row.status !== 'open' && row.status !== 'saved')) return;
  return { id: entry.id, boardId: entry.boardId, sessionId: entry.sessionId,
    status: row.status, text: row.text, title: row.title };
}

const link = ({ id, boardId, sessionId }: FeatureDraft): Link => ({ id, boardId, sessionId, ref: true });
const confirmed = new WeakSet<FeatureDraft>();
export function restoreDrafts(key: string, editor: Editor | null): Drafts {
  try {
    const saved = JSON.parse(localStorage.getItem(key) ?? 'null') as Disk | null;
    if (Array.isArray(saved?.entries)) {
      const entries: FeatureDraft[] = [];
      for (const entry of saved.entries) {
        if (!('ref' in entry)) { entries.push(entry); continue; }
        if (!editor) continue;
        const current = resolve(entry, readRow(source(editor, entry)));
        if (current) {
          confirmed.add(current);
          entries.push(current);
        }
      }
      return { entries, active: entries.find(e => e.id === saved.active && e.status === 'open')?.id };
    }
  } catch { /* Browser storage may be disabled. The shared document still works. */ }
  return { entries: [] };
}

// Save only the changed, as-yet unacknowledged edits in full. A reload can
// precede the websocket push. Never replay a submission from this journal.
export function persistDrafts(key: string, drafts: Drafts) {
  localStorage.setItem(key, JSON.stringify({ active: drafts.active,
    entries: drafts.entries.map(entry => confirmed.has(entry) ? link(entry) : entry) }));
}

export function followDrafts(editor: Editor, drafts: Drafts): Drafts {
  let changed = false;
  const entries: FeatureDraft[] = [];
  for (const entry of drafts.entries) {
    if (!confirmed.has(entry)) { entries.push(entry); continue; }
    const fresh = resolve(link(entry), readRow(source(editor, entry)));
    if (fresh && fresh.text === entry.text && fresh.status === entry.status && fresh.title === entry.title) {
      entries.push(entry);
      continue;
    }
    changed = true;
    if (fresh) {
      confirmed.add(fresh);
      entries.push(fresh);
    }
  }
  return changed ? { entries, active: entries.find(e => e.id === drafts.active && e.status === 'open')?.id } : drafts;
}

async function fingerprint(value: string) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(hash)].map(b => b.toString(16).padStart(2,'0')).join('');
}

// One debounced check per burst of edits, never an extra request per key.
// A failed check keeps the only recoverable copy until reconnect or reload.
export function compactDrafts(roomId: string, key: string, editor: Editor, current: () => Drafts) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let epoch = 0;
  const cancel = () => { ++epoch; clearTimeout(timer); };
  async function run(generation: number, attempt: number) {
    try {
      const state = current();
      const previous = localStorage.getItem(key);
      const candidates = state.entries.flatMap(entry => {
        if (!linkable(entry) || confirmed.has(entry)) return [];
        const raw = source(editor, entry), row = readRow(raw);
        if (row?.text !== entry.text || row.status !== entry.status || row.title !== entry.title) return [];
        return [{ entry, raw, name: prefix + entry.id }];
      });
      let remaining = false;
      for (let i = 0; i < candidates.length; i += 48) {
        const batch = candidates.slice(i, i + 48);
        const params = new URLSearchParams(batch.map(({ name }) => ['records', name]));
        const response = await fetch('/api/room/' + roomId + '/document?' + params, { cache: 'no-store', signal: AbortSignal.timeout(5000) });
        if (!response.ok) return;
        const body = await response.json();
        if (body.roomId !== roomId || !body.digests) return;
        const digests = await Promise.all(batch.map(item => fingerprint(JSON.stringify(item.raw))));
        if (generation !== epoch || current() !== state || localStorage.getItem(key) !== previous) return;
        batch.forEach(({ entry, raw, name }, j) => {
          if (body.digests[name] === digests[j] && source(editor, entry) === raw) confirmed.add(entry);
          else remaining = true;
        });
      }
      if (candidates.length) persistDrafts(key, state);
      if (!remaining) return;
    } catch { /* A pending edit is still recoverable. */ }
    if (generation === epoch && attempt < 4) timer = setTimeout(() => void run(generation, attempt + 1), 1000 * 2 ** attempt);
  }
  function schedule() {
    cancel();
    const generation = epoch;
    timer = setTimeout(() => void run(generation, 0), 550);
  }
  return { schedule, cancel };
}
