import { debateBriefSchema } from '../../shared/debate-brief';
import './source-clipping.css';

export function SourceClipping({ data }: { data: Record<string, unknown> }) {
  const result = debateBriefSchema.shape.sources.element.safeParse(data.source);
  if (!result.success) return <p>Source unavailable.</p>;
  const { clip, title, kind, url, publisher } = result.data;
  return (
    <article className="sheet-clip" data-kind={kind} data-testid="canvas-source">
      <div>
        <span>
          {kind === 'news' ? 'News' : 'Primary text'} · {String(data.order).slice(0, 2).padStart(2, '0')}
        </span>
        <strong>{publisher}</strong>
      </div>
      <h2 title={title}>{title}</h2>
      {clip?.crop && (
        <a href={clip.crop} target="_blank" rel="noopener noreferrer">
          <img data-testid="canvas-crop" src={clip.crop} alt={'Page detail from ' + publisher} />
        </a>
      )}
      {clip?.snippet ? (
        <q data-testid="canvas-snippet">{clip.snippet}</q>
      ) : (
        <p>This page could not be excerpted.</p>
      )}
      <footer>
        <small>{clip?.locator ?? 'Citation'}</small>
        <a href={url} target="_blank" rel="noopener noreferrer">
          View source ↗
        </a>
      </footer>
    </article>
  );
}
