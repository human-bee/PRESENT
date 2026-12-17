import { useEffect, useState } from 'react';
import {
  formatCaptionTime,
  MAX_CAPTION_FILE_BYTES,
  parseTimedCaptions,
  type CaptionCue,
  type VideoTranscript,
} from '../../shared/video-transcript';
import { controlVideo } from './youtube-controls';

export function YouTubeTranscript({ wrapper, objectId }: { wrapper: string; objectId: string }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<VideoTranscript | null>(null);
  const [error, setError] = useState('');
  const [seekError, setSeekError] = useState('');
  const [selected, setSelected] = useState<number>();
  const [importing, setImporting] = useState(false);
  const loading = open && !result && !error && !importing;

  useEffect(() => {
    if (!loading) return;
    const abort = new AbortController();
    const url = new URL(wrapper, location.origin);
    url.searchParams.set('captions', '1');
    void fetch(url, { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('Public captions are unavailable.');
        const transcript = (await response.json()) as VideoTranscript;
        if (!abort.signal.aborted) {
          setResult(transcript);
          if (!transcript.cues.length) setError('YouTube did not return a public caption track.');
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setError('Public captions are unavailable.');
      });
    return () => abort.abort();
  }, [loading, wrapper]);

  async function importFile(file?: File) {
    if (!file || importing) return;
    setError('');
    if (!/\.(vtt|srt)$/i.test(file.name) || file.size > MAX_CAPTION_FILE_BYTES) {
      setError('Choose a VTT or SRT file under 256 KB.');
      return;
    }
    setImporting(true);
    try {
      const captions = parseTimedCaptions(await file.text());
      if (!captions.cues.length) throw new Error('The file contains no valid timed captions.');
      setResult(captions);
      setError('');
      setSelected(undefined);
      setSeekError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'The captions file could not be read.');
    } finally {
      setImporting(false);
    }
  }

  async function seek(cue: CaptionCue, index: number) {
    setSeekError('');
    const reply = (await controlVideo({ id: objectId, command: 'seek', seconds: cue.start })) as {
      ready?: boolean;
      error?: unknown;
    };
    if (!reply.ready || reply.error)
      setSeekError('The player could not seek. Wait for it to load and try again.');
    else setSelected(index);
  }

  return (
    <>
      <button
        type="button"
        className="youtube-transcript-toggle"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
      >
        Transcript
      </button>
      {open && (
        <section className="youtube-transcript" aria-label="YouTube transcript">
          <header>
            <h3>Transcript</h3>
            <button type="button" aria-label="Close transcript panel" onClick={() => setOpen(false)}>
              ×
            </button>
          </header>
          {loading && <p role="status">Loading public captions…</p>}
          {error && <p role="status">{error}</p>}
          {seekError && <p role="status">{seekError}</p>}
          <label>
            Import captions
            <input
              type="file"
              accept=".vtt,.srt"
              disabled={importing}
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                void importFile(file);
              }}
            />
          </label>
          {result?.cues.length ? (
            <ol>
              {result.cues.map((cue, index) => (
                <li key={cue.start + ':' + index}>
                  <button
                    type="button"
                    aria-current={selected === index ? 'time' : undefined}
                    aria-label={`Seek to ${formatCaptionTime(cue.start)}`}
                    onClick={() => void seek(cue, index)}
                  >
                    {formatCaptionTime(cue.start)}
                  </button>
                  <span>{cue.text}</span>
                </li>
              ))}
            </ol>
          ) : null}
          {result?.truncated && <small>Showing the first {result.cues.length} caption cues.</small>}
        </section>
      )}
    </>
  );
}
