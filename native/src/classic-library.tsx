import { useState } from 'react';
import { Icon } from './icons';

import { classicLibrary, type ClassicName } from '../shared/classic-catalog';
export { classicLibrary, type ClassicName };

export function ClassicLibrary({
  choose,
  back,
}: {
  choose: (key: ClassicName) => Promise<void>;
  back: () => void;
}) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState('All');
  const [busy, setBusy] = useState<ClassicName>();
  const [error, setError] = useState('');
  const shown = classicLibrary.filter(
    ([id, title, , hint, group]) =>
      (filter === 'All' || filter === group) &&
      [id, title, hint].join(' ').toLowerCase().includes(query.trim().toLowerCase()),
  );
  return (
    <section aria-label="Classic library" className="classic-library">
      <div className="library-head">
        <button type="button" onClick={back}>
          ‹ Back
        </button>
        <h2>Classic library</h2>
        <small>{shown.length} {shown.length === 1 ? 'tool' : 'tools'}</small>
      </div>
      <input
        type="search"
        aria-label="Find a Classic tool"
        placeholder="Find a tool…"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <div className="library-filter">
        {['All', 'Meet', 'Work', 'Discover', 'Create', 'Play'].map((group) => (
          <button key={group} type="button" aria-pressed={filter === group} onClick={() => setFilter(group)}>
            {group}
          </button>
        ))}
      </div>
      {error && <p role="alert">{error}</p>}
      <div className="library-grid">
        {shown.map(([id, title, icon, hint]) => (
          <button
            key={id}
            type="button"
            disabled={!!busy}
            data-classic={id}
            onClick={async () => {
              setBusy(id);
              setError('');
              try {
                await choose(id);
              } catch (error) {
                setError(error instanceof Error ? error.message : 'The tool could not be added.');
              } finally {
                setBusy(undefined);
              }
            }}
          >
            <Icon name={icon} size={18} />
            <span>
              {title}
              <small>{busy === id ? 'Opening…' : hint}</small>
            </span>
          </button>
        ))}
      </div>
      {!shown.length && <p>No matches. Try another name or category.</p>}
    </section>
  );
}
