import type { z } from 'zod';
import type { findings, forecast, links } from '../../shared/room-apps';

type Sources = z.infer<typeof links>;
type Forecast = z.infer<typeof forecast>;
type Report = z.infer<typeof findings>;
type Action = (name: string, input: Record<string, unknown>) => Promise<void>;

function node<K extends keyof HTMLElementTagNameMap>(tag: K, text = '') {
  const el = document.createElement(tag);
  el.textContent = text;
  return el;
}
function action(label: string, run: () => Promise<void>) {
  const b = node('button', label);
  b.type = 'button';
  b.onclick = () => void run();
  return b;
}
function picker(label: string, items: string[][]) {
  const select = node('select');
  select.setAttribute('aria-label', label);
  for (const [value, name] of items) select.add(new Option(name, value));
  return select;
}
function input(label: string, placeholder: string, initial = '') {
  const field = node('input');
  field.setAttribute('aria-label', label);
  field.placeholder = placeholder;
  field.maxLength = 600;
  field.value = initial;
  return field;
}
function row(...children: HTMLElement[]) {
  const el = node('div');
  el.className = 'row';
  el.append(...children);
  return el;
}
function when(at: number) {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

export function providerView(
  main: HTMLElement,
  mode: string,
  initial: string,
  call: Action,
  open: (url: string) => void,
) {
  const weather = mode === 'weather',
    video = mode === 'video_search';
  const header = node('h1', weather ? 'Weather' : video ? 'Find a video' : 'Research');
  const field = input(
    weather ? 'Location' : 'Search query',
    weather ? 'City, region' : video ? 'Topic or YouTube link' : 'Question or claim',
    initial,
  );
  const days = picker('Forecast days', [
    ['7', '7 days'],
    ['3', '3 days'],
    ['14', '14 days'],
  ]);
  const unit = picker('Temperature unit', [
    ['fahrenheit', '°F'],
    ['celsius', '°C'],
  ]);
  const status = node('div');
  status.className = 'status';
  status.setAttribute('role', 'status');
  const results = node('section');
  let latest: Report | undefined,
    marks: Sources = [],
    busy = false;
  async function submit(name: string, args: Record<string, unknown>) {
    if (busy) return;
    busy = true;
    status.textContent = 'Working…';
    try {
      await call(name, args);
      status.textContent =
        name === 'embed_video'
          ? 'Video sent to the canvas.'
          : name === 'add_research'
            ? 'Source added to the canvas.'
            : 'Shared with the room.';
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : 'Try again.';
    } finally {
      busy = false;
    }
  }
  function search() {
    const query = field.value.trim();
    if (!query) {
      status.textContent = 'Enter a search first.';
      return Promise.resolve();
    }
    return weather
      ? submit('get_forecast', { location: query, days: Number(days.value), unit: unit.value })
      : submit(video ? 'search_videos' : 'search_sources', { query });
  }
  const run = action(weather ? 'Get forecast' : 'Search', search);
  const controls = row(field, run);
  field.onkeydown = (e) => {
    if (e.key === 'Enter') void search();
  };
  main.replaceChildren(header, controls);
  if (weather) {
    field.maxLength = 120;
    main.append(row(days, unit, node('small', 'Data by Open-Meteo')));
  }
  if (video)
    main.append(action('Embed pasted link', () => submit('embed_video', { url: field.value.trim() })));
  const filter = picker('Show sources', [
    ['all', 'Latest sources'],
    ['saved', 'Bookmarks'],
  ]);
  if (!weather && !video) {
    const synthesize = action('Synthesize', () => {
      const items = marks.length ? marks : latest?.sources;
      if (!items?.length) {
        status.textContent = 'Search or save sources first.';
        return Promise.resolve();
      }
      const urls = items.map((item) => item.url).join(' ');
      if (urls.length > 480) {
        status.textContent = 'Choose a smaller set of bookmarks to synthesize.';
        return Promise.resolve();
      }
      return submit('search_sources', {
        query: 'Synthesize these sources with citations and identify disagreements. ' + urls,
      });
    });
    main.append(
      row(
        filter,
        synthesize,
        action('Add to room', () => submit('add_research', {})),
      ),
    );
  }
  main.append(status, results);
  function draw() {
    results.replaceChildren();
    const visible = filter.value === 'saved' ? marks : (latest?.sources ?? []);
    if (latest && filter.value !== 'saved') {
      results.append(node('small', when(latest.at) + ' · ' + latest.query), node('p', latest.answer));
      if (!visible.length)
        results.append(node('small', video ? 'No playable links found.' : 'No cited sources returned.'));
    }
    if (!latest && !marks.length) {
      results.append(
        node(
          'p',
          video
            ? 'Find a video, then place a player with transcript controls.'
            : 'Searches and cited sources are shared. Save sources to compare them later.',
        ),
      );
    }
    for (const entry of visible) {
      const card = node('article');
      const saved = marks.some((x) => x.url === entry.url);
      const link = node('a', entry.title || new URL(entry.url).hostname);
      link.href = entry.url;
      link.onclick = (event) => {
        event.preventDefault();
        open(entry.url);
      };
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      const source = node('small', entry.url);
      source.className = 'source-url';
      card.append(link, source);
      if (video) card.append(action('Embed video', () => submit('embed_video', { url: entry.url })));
      else
        card.append(
          row(
            action(saved ? 'Remove bookmark' : 'Bookmark', () => {
              if (!saved && marks.length >= 6) {
                status.textContent = 'Remove a bookmark before adding a seventh.';
                return Promise.resolve();
              }
              return submit('bookmark_sources', {
                bookmarks: saved ? marks.filter((x) => x.url !== entry.url) : [...marks, entry],
              });
            }),
            action('Check source', () => {
              if (entry.url.length > 420) {
                status.textContent = 'The source URL is too long to check here.';
                return Promise.resolve();
              }
              return submit('search_sources', {
                query:
                  'Independently check the claim in ' +
                  entry.url +
                  ' against primary sources. Cite evidence. ' +
                  field.value.slice(0, 85),
              });
            }),
          ),
        );
      results.append(card);
    }
  }
  filter.onchange = draw;
  return (state: { latest?: Forecast | Report; bookmarks?: Sources }) => {
    if (!weather) {
      latest = state.latest as Report | undefined;
      marks = state.bookmarks ?? [];
      draw();
      return;
    }
    const data = state.latest as Forecast | undefined;
    if (!data) {
      results.replaceChildren(node('p', 'Choose a place to share its forecast with the room.'));
      return;
    }
    run.textContent = 'Refresh';
    if (!field.value) field.value = data.location;
    unit.value = data.unit;
    days.value = String(data.days);
    const speed = data.unit === 'fahrenheit' ? ' mph' : ' km/h';
    const symbol = data.unit === 'fahrenheit' ? '°F' : '°C';
    results.replaceChildren(
      node('h2', data.place),
      node('small', 'Updated ' + when(data.at) + ' · Daily high and low · Rain chance · Wind'),
    );
    for (const p of data.periods) {
      const bar = row(
        node('strong', p.day.slice(5)),
        node('span', p.sky),
        node('b', Math.round(p.hi) + ' / ' + Math.round(p.lo) + symbol),
        node('small', p.chance == null ? '—' : p.chance + '%'),
        node('small', p.wind == null ? '—' : p.direction + ' ' + Math.round(p.wind) + speed),
      );
      bar.classList.add('forecast-row');
      results.append(bar);
    }
  };
}

export function linearControls(call: Action) {
  const line = node('section');
  const issue = input('Linear issue ID', 'Issue ID');
  const change = picker('Linear action', [
    ['update', 'Update'],
    ['create', 'Create'],
    ['move', 'Move'],
  ]);
  const text = input('Requested change', 'Title, edits or target status');
  const status = node('small');
  status.setAttribute('role', 'status');
  const lookup = action('Refresh from Linear', async () => {
    try {
      await call('review_linear', { action: 'lookup' });
    } catch {
      status.textContent = 'Open Connected apps to reconnect Linear.';
    }
  });
  const request = action('Prepare change', async () => {
    if ((change.value !== 'create' && !issue.value.trim()) || !text.value.trim()) {
      status.textContent = 'Fill in the issue and requested change.';
      return;
    }
    try {
      await call('review_linear', {
        action: change.value,
        issue: issue.value.trim(),
        text: text.value.trim(),
      });
      status.textContent = 'Review the draft in the composer.';
    } catch {
      status.textContent = 'Could not open the review.';
    }
  });
  const details = node('details');
  details.append(
    node('summary', 'Create, edit or move an issue'),
    row(change, issue),
    row(text, request),
    status,
  );
  change.onchange = () => {
    issue.disabled = change.value === 'create';
  };
  line.append(row(lookup, node('small', 'Results stay private until shared.')), details);
  return line;
}
