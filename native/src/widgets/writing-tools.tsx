import { useState } from 'react';
import { TLDOCUMENT_ID, useEditor } from 'tldraw';
import { readTranscriptWindow } from '../../shared/transcript';
import { useWidgetRuntime } from '../tldraw/widget-runtime';
import type { RoomObject } from '../../shared/room';

type Mode = 'summarize' | 'draft' | 'revise';
type Suggestion = { source: string; text: string; mode: Mode };
export function WritingTools({
  roomId,
  source,
  apply,
  editable = false,
  label = 'Writing tools',
}: {
  roomId: string;
  source: () => string;
  apply: (text: string, mode: Mode) => Promise<void> | void;
  editable?: boolean;
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [direction, describe] = useState(''),
    [draft, show] = useState<Suggestion>();
  async function request(mode: Mode) {
    if (busy) return;
    const before = source();
    const text = mode === 'draft' ? direction : before;
    if (!text.trim()) {
      setError('Add text or describe a draft first.');
      return;
    }
    setBusy(true);
    setError('');
    show(undefined);
    try {
      const response = await fetch('/api/instruments/write', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: AbortSignal.timeout(130000),
        body: JSON.stringify({
          roomId,
          mode,
          requestId: crypto.randomUUID(),
          text: text.slice(0, 12000),
          direction,
        }),
      });
      const result = await response.json();
      if (!response.ok || typeof result.text !== 'string') throw Error(result.error || 'No draft returned.');
      show({ mode, source: before, text: result.text });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not write a draft.');
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="writing-tools">
      <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
        ✧ {label}
      </button>
      {open && (
        <section className="writing-review" aria-label={label}>
          <strong>{label}</strong>
          <small>
            Review before sharing. Only the current text and your instructions go to the room’s writing model.
          </small>
          <input
            aria-label="Writing instructions"
            placeholder="What should change?"
            maxLength={1200}
            value={direction}
            onChange={(e) => describe(e.target.value)}
          />
          <div className="instrument-actions">
            {editable && (
              <>
                <button
                  type="button"
                  disabled={busy || !direction.trim()}
                  onClick={() => void request('draft')}
                >
                  Draft
                </button>
                <button
                  type="button"
                  disabled={busy || !direction.trim()}
                  onClick={() => void request('revise')}
                >
                  Revise
                </button>
              </>
            )}
            <button type="button" disabled={busy} onClick={() => void request('summarize')}>
              Summarize
            </button>
          </div>
          {busy && <small role="status">Writing…</small>}
          {draft && (
            <>
              <textarea
                rows={6}
                aria-label="Proposed text"
                value={draft.text}
                onChange={(e) => show({ ...draft, text: e.target.value })}
              />
              <button
                type="button"
                disabled={busy}
                onClick={async () => {
                  if (editable && source() !== draft.source) {
                    setError('The text changed. Review the latest version before applying a revision.');
                    return;
                  }
                  setBusy(true);
                  try {
                    await apply(draft.text, draft.mode);
                    show(undefined);
                    setOpen(false);
                    setError('');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Unable to update the room.');
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                {editable ? 'Apply and keep previous version' : 'Share summary'}
              </button>
            </>
          )}
          {error && <p role="alert">{error}</p>}
        </section>
      )}
    </div>
  );
}

export function DocumentTools({
  object,
  save,
}: {
  object: RoomObject;
  save: (state: Record<string, unknown>) => unknown;
}) {
  const { roomId, selfId } = useWidgetRuntime();
  const editor = useEditor();
  const brief = object.data.capability === 'brief';
  const field = brief ? 'summary' : 'markdown';
  const state = object.data.state as Record<string, unknown>;
  const text = String(state?.[field] ?? '');
  return (
    <WritingTools
      roomId={roomId}
      label={brief ? 'Summarize conversation' : 'Writing tools'}
      source={() => {
        if (!brief) return text;
        const doc = editor.store.get(TLDOCUMENT_ID);
        return (
          readTranscriptWindow(doc ? [doc] : [])
            .entries.slice(-60)
            .map((e) => e.text)
            .join('\n') || text
        );
      }}
      editable={!brief}
      apply={async (value) => {
        if (value.length > (brief ? 4000 : 6000)) throw Error('Shorten this draft to fit the document.');
        const key = crypto.randomUUID();
        const next = brief && text ? text + '\n\n' + value : value;
        if (brief && next.length > 4000) throw Error('The brief would exceed 4,000 characters.');
        const change = {
          [field]: next,
          ...(!brief && text ? { ['version:' + key]: { id: key, text, actor: selfId, at: Date.now() } } : {}),
        };
        if (new TextEncoder().encode(JSON.stringify({ ...state, ...change })).length > 16000)
          throw Error('Save a copy in a fresh document to keep earlier versions intact.');
        await save(change);
      }}
    />
  );
}
