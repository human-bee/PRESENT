import { useState, type FormEvent } from 'react';
import { TLDOCUMENT_ID, useValue, type Editor } from 'tldraw';
import {
  MAX_CONTEXT_SOURCE_CHARS,
  MAX_SELECTED_DOCUMENT_SOURCES,
  readDocumentText,
} from '../shared/document-sources';
import type { RoomEvent, RoomObject } from '../shared/room';
import { WritingTools } from './widgets/writing-tools';
import { readTranscriptWindow } from '../shared/transcript';

type Sources = {
  openSource?: boolean;
  documents: RoomObject[];
  selected: string[];
  onAddSource?: (title: string, text: string) => boolean;
  onToggleSource: (id: string) => void;
};

function MemorySources({ openSource, documents, selected, onAddSource, onToggleSource }: Sources) {
  const [adding, setAdding] = useState(!!openSource);
  const [title, setTitle] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [reading, setReading] = useState(false);
  const count = documents.filter((doc) => selected.includes(doc.id)).length;

  async function fromFile(file?: File) {
    if (!file || reading) return;
    setError('');
    if (!/\.(txt|md|markdown)$/i.test(file.name) || file.size > MAX_CONTEXT_SOURCE_CHARS * 4) {
      setError('Choose a text or Markdown file within the 6,000-character limit.');
      return;
    }
    setReading(true);
    try {
      const content = await file.text();
      if (content.length > MAX_CONTEXT_SOURCE_CHARS || content.includes('\0') || !content.trim()) {
        setError('Choose a nonempty text file within the 6,000-character limit.');
        return;
      }
      setTitle(file.name.replace(/\.(txt|md|markdown)$/i, '').slice(0, 100));
      setText(content);
    } catch {
      setError('The file could not be read. Try pasting the text.');
    } finally {
      setReading(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!title.trim() || !text.trim() || text.length > MAX_CONTEXT_SOURCE_CHARS || reading) return;
    if (onAddSource?.(title.trim(), text)) {
      setTitle('');
      setText('');
      setError('');
      setAdding(false);
    } else setError('Wait for the room to connect and try again.');
  }

  return (
    <section className="memory-sources" aria-label="Context sources">
      <header>
        <h3>Context sources</h3>
        {onAddSource && (
          <button type="button" onClick={() => setAdding((value) => !value)} aria-expanded={adding}>
            Add source
          </button>
        )}
      </header>
      {adding && onAddSource && (
        <form onSubmit={save}>
          <label>
            Source title
            <input
              maxLength={100}
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              required
            />
          </label>
          <label>
            Source text
            <textarea
              value={text}
              maxLength={MAX_CONTEXT_SOURCE_CHARS}
              required
              rows={4}
              onChange={(event) => setText(event.target.value)}
              placeholder="Paste text or Markdown"
            />
          </label>
          <label>
            Text or Markdown file
            <input
              type="file"
              accept=".txt,.md,.markdown,text/plain,text/markdown"
              disabled={reading}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void fromFile(file);
              }}
            />
          </label>
          <button type="submit" disabled={reading}>
            {reading ? 'Reading file…' : 'Save as shared document'}
          </button>
          {error && <small role="alert">{error}</small>}
        </form>
      )}
      {documents.length ? (
        <>
          <p>
            Choose up to {MAX_SELECTED_DOCUMENT_SOURCES} documents to include with composer requests.
          </p>
          <ul>
            {documents.map((doc) => {
              const checked = selected.includes(doc.id);
              return (
                <li key={doc.id}>
                  <label>
                    <input
                      type="checkbox"
                      aria-label={`Use ${doc.title} as context`}
                      checked={checked}
                      disabled={!checked && count >= MAX_SELECTED_DOCUMENT_SOURCES}
                      onChange={() => onToggleSource(doc.id)}
                    />
                    <span>{doc.title}</span>
                  </label>
                </li>
              );
            })}
          </ul>
        </>
      ) : (
        <p>Add a snippet or a document to give the agent context on request.</p>
      )}
    </section>
  );
}

export function RoomMemory({
  roomId,
  openSource,
  editor,
  events,
  documents,
  selected,
  onAddSource,
  onToggleSource,
}: { editor: Editor | null; events: RoomEvent[]; roomId?:string } & Sources) {
  const [query, setQuery] = useState('');
  const transcript = useValue('room transcript', () => {
    const document = editor?.store.get(TLDOCUMENT_ID);
    return readTranscriptWindow(document ? [document] : []);
  }, [editor]);
  const entries = [
    ...events.map((event) => ({ ...event, source: 'activity' })),
    ...transcript.entries.map((entry) => ({
      ...entry,
      actor: entry.role === 'assistant' ? 'PRESENT' : 'Room audio',
      source: 'caption',
    })),
  ]
    .filter((entry) => entry.text.toLowerCase().includes(query.toLowerCase()))
    .sort((a, b) => b.at - a.at)
    .slice(0, 80);
  return (
    <aside className="popover memory-panel overlay" aria-label="Room memory">
      <h2>Room memory</h2>
      <MemorySources openSource={openSource}
        documents={documents.filter((doc) => readDocumentText(doc).trim())}
        selected={selected}
        onAddSource={onAddSource}
        onToggleSource={onToggleSource}
      />
      {transcript.omitted > 0 && (
        <p>
          <small>
            Recent captions retained. {transcript.omitted} older captions are no longer in this room.
          </small>
        </p>
      )}
      <input
        className="memory-search"
        aria-label="Search room memory"
        placeholder="Find a thought, decision or moment…"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      {roomId&&onAddSource&&<WritingTools roomId={roomId} label={selected.length?'Summarize selected sources':'Summarize matches'}
        source={()=>selected.length?documents.filter(d=>selected.includes(d.id)).map(readDocumentText).join('\n'):entries.map(e=>e.text).join('\n')}
        apply={text=>{if(!onAddSource('Room summary',text))throw Error('This room is unavailable.')}}/>}
      {entries.length ? (
        entries.map((entry) => (
          <p key={`${entry.source}:${entry.id}`}>
            <span>{entry.text}</span>
            <small>
              {entry.actor} ·{' '}
              {new Date(entry.at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}
            </small>
          </p>
        ))
      ) : (
        <p>{query ? 'No matching room memory.' : 'No saved activity or captions yet.'}</p>
      )}
    </aside>
  );
}
