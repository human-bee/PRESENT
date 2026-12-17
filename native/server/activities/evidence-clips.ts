import { execFile } from 'node:child_process';
import { lookup } from 'node:dns/promises';
import { request } from 'node:https';
import { fileURLToPath } from 'node:url';
import { imageSize } from 'image-size';
import ipaddr from 'ipaddr.js';
import type { Page } from 'playwright';

export type ClipSource = { url: string; title: string; excerpt: string };
export type Clip = {
  snippet: string;
  crop?: string;
  method: 'page' | 'pdf' | 'firecrawl' | 'excerpt' | 'unavailable';
  locator?: string;
};
export type CrawlPage = { markdown?: string; screenshot?: string; html?: string };
const none: Clip = { snippet: '', method: 'unavailable' };
const maxDocument = 6_000_000;
const maxCrop = 64_000;

export function publicClipURL(raw: string) {
  const u = new URL(raw);
  if (
    u.protocol !== 'https:' ||
    u.username ||
    u.password ||
    u.port ||
    !u.hostname.includes('.') ||
    /(?:^|\.)(?:localhost|local|lan|internal|home|ts\.net)\.?$/.test(u.hostname) ||
    ipaddr.isValid(u.hostname)
  )
    throw Error('Expected a public HTTPS source');
  return u;
}

// Restrict redirects and pin a public IPv4 address for the entire connection.
// All non-HTML responses, including a remote screenshot, take the same path.
async function download(
  raw: string,
  signal: AbortSignal,
  redirects = 0,
): Promise<{ type: string; bytes: Buffer }> {
  const u = publicClipURL(raw);
  const ips = await lookup(u.hostname, { all: true, family: 4 });
  if (!ips.length || ips.some((i) => ipaddr.parse(i.address).range() !== 'unicast'))
    throw Error('Non-public host');
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = request(
      u,
      {
        agent: false,
        signal,
        timeout: 5000,
        family: 4,
        headers: { 'User-Agent': 'PRESENT/1.0 (public source verification)', 'Accept-Encoding': 'identity' },
        lookup: (_hostname, _options, done) => done(null, ips[0].address, 4),
      },
      (res) => {
        const type = (res.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
        const status = res.statusCode || 0;
        if (status >= 300 && status < 400 && res.headers.location && redirects < 3) {
          res.destroy();
          try {
            resolve(download(new URL(res.headers.location, u).href, signal, redirects + 1));
          } catch (e) {
            reject(e);
          }
          return;
        }
        if (
          status !== 200 ||
          !['text/html', 'application/pdf', 'image/png', 'image/jpeg', 'image/webp'].includes(type)
        ) {
          res.destroy();
          reject(Error('Unsupported source'));
          return;
        }
        const chunks: Buffer[] = [];
        let count = 0;
        res.on('error', reject);
        res.on('data', (b: Buffer) => {
          count += b.length;
          if (count > maxDocument) res.destroy(Error('Source too large'));
          else chunks.push(b);
        });
        res.on('end', () => resolve({ type, bytes: Buffer.concat(chunks) }));
      },
    );
    req.on('timeout', () => req.destroy(Error('Source timed out')));
    req.on('error', reject);
    req.end();
  });
}
const tokens = (s: string) =>
  s
    .normalize('NFKC')
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
const filler = new Set(
  'the a an i for with and upon these this here that has into our is are of its out as it not be which within under from original act source their how who each only after'.split(
    ' ',
  ),
);
function terms(s: string) {
  return [
    ...new Set(tokens(s).filter((t) => !filler.has(t) && (t.length >= 3 || /\d/.test(t) || t === 'ai'))),
  ].slice(0, 75);
}
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const stopEnd =
  /^(?:a|the|that|this|and|but|because|than|when|why|as|if|how|was|is|or|on|in|for|its|at|has|they|which|whose|there|with|to|into|any|only|each|per|not|by|of|will|may|shall|would|should|must|can|from|among|between|within|such|these|under|also|whether|through|all|been|include|are|one|more|enough|their|your|our|very|so|it|his|her|other|i)$/i;
const fillerLine =
  /enable javascript|captcha|subscribe now|privacy policy|cookie (?:policy|consent)|just a moment|please (?:sign|log) in|access denied|all rights reserved|social share|skip to content|you may also like|accept cookies|sign up for|sign in to|^[^ ]+:\/\//i;
const abbreviations =
  /(?:\b(?:Gov|Sen|Rep|Mr|Mrs|Ms|Prof|Dr|Mt|St|Jr|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sept?|Oct|Nov|Dec)|\b[A-Z])\.$/i;
const endsSentence = (s: string) => /[.!?]["'’”)]?$/.test(s) && !abbreviations.test(s);
const focusStart =
  /^(?:within|until|under|following|after|if|every|all|from|during|by|before|in|on|a|an|the|any|no|each|both|at|once|between|to|without)$/i;
const standalone =
  /(?:\b(?:shall|must|will|would|may|is|was|are|has|had|require[sd]?|report[s]?|provide[sd]?|can|should)\b)/i;
function isTitle(line: string, title: string) {
  const body = tokens(line).join(' '),
    head = tokens(title).join(' ');
  return (
    head.length >= 20 &&
    (body === head ||
      head.startsWith(body + ' ') ||
      (body.startsWith(head + ' ') && body.length < head.length + 14))
  );
}
// Legislative print layouts often insert line numbers in a separate margin.
// Only remove a sequence of incrementing labels, leaving all words untouched.
export function stripMargins(block: string) {
  const margin = /^[ \t]*([0-9]{1,3})[ \t]+(?=[A-Za-z])/gm;
  const lines = Array.from(block.matchAll(margin));
  if (
    lines.length < 3 ||
    lines.slice(1).filter((m, i) => Number(m[1]) === Number(lines[i][1]) + 1).length < lines.length * 0.6
  )
    return block;
  return block.replace(margin, '');
}
// Each candidate remains a contiguous quote. Match the brief's concepts but
// prefer a full sentence or complete clause, never an arbitrary 20-word cut.
export function clipPassage(blocks: string[], query: string, title = '') {
  const vocabulary = new Map<string, number>();
  for (const t of terms(title)) vocabulary.set(t, 0.55);
  for (const t of terms(query)) vocabulary.set(t, /^\d+$/.test(t) ? 6 : 2);
  const termsFor = (word: string) => tokens(word).filter((t) => vocabulary.has(t));
  let high = -Infinity,
    best = '';
  for (const block of blocks.slice(0, 3000)) {
    // A page or fixed-width law column can break both words and paragraphs.
    // Never invent a joined spelling. Dismiss fragments on either side of a hyphen.
    const line = clean(stripMargins(block)).slice(0, 65000);
    if (line.length < 26 || fillerLine.test(line) || isTitle(line, title)) continue;
    const words = line.split(' ');
    const keys = words.map(termsFor);
    for (let i = 0; i < words.length; i++) {
      if (i && /[-‐‑]$/.test(words[i - 1])) continue;
      const beginning = i === 0 || endsSentence(words[i - 1]);
      const clause = beginning || /[,:;—]$/.test(words[i - 1]);
      const opener = focusStart.test(words[i]);
      if (!clause && !opener && !keys[i].length) continue;
      if (/^(?:and|but|or|nor|which|has|have|because|if|whose|it|that)$/i.test(words[i]) && !beginning)
        continue;
      if (
        !i &&
        /^[A-Z]{1,5}$/.test(words[i]) &&
        !keys[i].length &&
        /^(?:SHALL|WILL|MUST|MAY)$/.test(words[i + 1])
      )
        continue;
      const matched = new Set<string>();
      for (let end = i; end < words.length && end < i + 20; end++) {
        const tail = words[end],
          terminal = endsSentence(tail);
        for (const key of keys[end]) matched.add(key);
        if (
          end - i >= 7 &&
          matched.size &&
          !stopEnd.test(tail.replace(/[^a-z]/gi, '')) &&
          !/[-/“\[(]$/.test(tail)
        ) {
          const whole = terminal || end === words.length - 1;
          const previous = words[end - 1];
          const next = words[end + 1] || '';
          const edge =
            whole ||
            /[,;:—]$/.test(tail) ||
            /^(?:and|but|or|if|when|unless|after|before|with|while|of|from|to|under|during|which)$/i.test(
              next,
            );
          const pick = words
            .slice(i, end + 1)
            .join(' ')
            .replace(/[,;:]$/, '');
          if (pick.length > 205) break;
          if (!edge && !/(?:hours?|days?|minutes?|weeks?|months?|years?|percent|%|[0-9]+)[.?!]?$/i.test(tail))
            continue;
          if (
            /^(?:[0-9]{1,3}\s{1,2}|[-–|\])])/.test(pick) ||
            /\b(?:\w+-\s+\w+|https?:\/\/|\d+\s+\d+\s+\d+)\b/i.test(pick) ||
            (/^[\p{Ll}]{1,4} /u.test(pick) && !opener && !keys[i].length)
          )
            continue;
          if (
            /\b(?:one or more|including|such as|rather than|a|an|several|each of|because|more than|and the)$/i.test(
              pick,
            ) ||
            (/\d$/.test(tail) && /^(?:days?|hours?|minutes?|percent|million|billion)/i.test(next)) ||
            (/^(?:and|or)$/i.test(previous) && !whole)
          )
            continue;
          if (!whole && !clause && !opener && !standalone.test(pick)) continue;
          const match = [...matched].reduce((score, t) => score + (vocabulary.get(t) || 0), 0);
          const numeric = /\b(?:\d+|[a-z]+-[a-z]+) (?:hours?|days?|weeks?|minutes?|percent)\b/i.test(pick);
          const score =
            (/^within$/i.test(words[i]) ? 2.2 : 0) +
            (/^report$/i.test(words[i]) ? 2 : 0) +
            (numeric ? 16 : 0) +
            match +
            (/^(?:within|after|during|under)$/i.test(words[i]) && terminal ? 2.0 : 0) +
            (beginning ? 3 : clause ? 1.6 : opener ? 1.5 : 0) +
            (terminal ? 4 : whole ? 1.5 : 1) +
            (beginning && terminal ? 3 : 0) +
            (standalone.test(pick) ? 1.4 : 0) +
            (opener && whole ? 1.5 : 0) -
            Math.abs(end - i + 1 - 15) * 0.07;
          if (score > high) {
            best = pick;
            high = score;
          }
        }
        if (terminal) break;
      }
    }
  }
  return best;
}
export function markdownPassage(markdown: string, query: string, title: string) {
  const lines = markdown
    .slice(0, 240000)
    .replace(/!?\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/[*_~`]+/g, '')
    .split(/\r?\n/);
  const headings = lines
    .filter((l) => /^\s*#{1,6}\s+/.test(l) || isTitle(l, title))
    .map((l) => clean(l.replace(/^\s*#{1,6}\s+/, '')));
  const body = lines.filter((l) => !/^\s*#{1,6}\s+/.test(l) && !isTitle(l, title));
  // Preserve block boundaries but consider neighboring lines of statutory text.
  const prose = body
    .join('\n')
    .split(/\n\s*\n/)
    .map(stripMargins);
  const best = clipPassage(prose, query, title) || clipPassage(body, query, title);
  if (best) return { snippet: best, headline: false };
  const heading = headings.find(
    (l) =>
      l.length >= 25 &&
      l.length <= 205 &&
      l.split(' ').length <= 20 &&
      !fillerLine.test(l) &&
      isTitle(l, title),
  );
  return { snippet: heading || '', headline: !!heading };
}
function pdfClip(bytes: Buffer, src: ClipSource, signal: AbortSignal): Promise<Clip> {
  const py = process.env.PRESENT_CLIP_PYTHON || 'python3';
  const script = fileURLToPath(new URL('./clip-pdf.py', import.meta.url));
  return new Promise((resolve, reject) => {
    const child = execFile(
      py,
      ['-I', script],
      { timeout: 5500, signal, env: { PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, maxBuffer: 90000 },
      (error, stdout) => {
        if (error) {
          reject(error);
          return;
        }
        try {
          const data = JSON.parse(stdout) as Clip;
          if (data.crop && data.crop.length > maxCrop) delete data.crop;
          resolve(data);
        } catch (e) {
          reject(e);
        }
      },
    );
    child.stdin?.on('error', reject);
    child.stdin?.write(
      JSON.stringify({
        page: new URLSearchParams(new URL(src.url).hash.slice(1)).get('page'),
        terms: terms(src.excerpt || src.title),
      }) + '\n',
    );
    child.stdin?.end(bytes);
  });
}
let renders = Promise.resolve();
function isolated<T>(signal: AbortSignal, paint: (page: Page) => Promise<T>) {
  const job = renders.then(async () => {
    signal.throwIfAborted();
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({
      headless: true,
      timeout: 5000,
      chromiumSandbox: true,
      args: [
        '--disable-gpu',
        '--disable-background-networking',
        '--disable-extensions',
        '--host-resolver-rules=MAP * ~NOTFOUND',
      ],
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR },
    });
    const cancel = () => void browser.close().catch(() => {});
    signal.addEventListener('abort', cancel, { once: true });
    try {
      signal.throwIfAborted();
      const page = await browser.newPage({
        javaScriptEnabled: false,
        offline: true,
        serviceWorkers: 'block',
        acceptDownloads: false,
        viewport: { width: 620, height: 580 },
        deviceScaleFactor: 2,
      });
      await page.route('**/*', (route) => route.abort());
      page.setDefaultTimeout(3200);
      return await paint(page);
    } finally {
      signal.removeEventListener('abort', cancel);
      await browser.close().catch(() => {});
    }
  });
  renders = job.then(
    () => {},
    () => {},
  );
  return job;
}

// Encode pixels on the isolated page with no third-party scripts, network or
// cookies. For supplied page screenshots, a header crop is not a quote crop.
async function encode(page: Page, b: Buffer, type: string, whole = false) {
  const { width, height } = imageSize(b);
  if (!width || !height || width * height > 18_000_000) return undefined;
  const result = await page.evaluate(
    async ({ uri, max, whole }) => {
      const image = new Image();
      image.src = uri;
      await image.decode();
      const w = image.naturalWidth,
        h = whole ? image.naturalHeight : Math.min(image.naturalHeight, Math.round(w * 0.36));
      const canvas = document.createElement('canvas');
      canvas.width = Math.min(w, 900);
      canvas.height = Math.round((h * canvas.width) / w);
      const ctx = canvas.getContext('2d')!;
      ctx.drawImage(image, 0, 0, w, h, 0, 0, canvas.width, canvas.height);
      for (const quality of [0.9, 0.77, 0.55, 0.34]) {
        const src = canvas.toDataURL('image/webp', quality);
        if (src.length < max) return src;
      }
    },
    { uri: 'data:' + type + ';base64,' + b.toString('base64'), max: maxCrop, whole },
  );
  return result;
}

async function htmlClip(html: string, src: ClipSource, signal: AbortSignal, markdown = '') {
  if (
    html.length > 2_500_000 ||
    /<title>[^<]*(?:Access denied|Just a moment|captcha|verify you are human|blocked)/i.test(html)
  )
    return none;
  return isolated(signal, async (p): Promise<Clip> => {
    // Keep the publisher's structure and inline styles. External assets never load.
    const head =
      "<meta http-equiv=\"Content-Security-Policy\" content=\"default-src 'none'; style-src 'unsafe-inline'; form-action 'none'; base-uri 'none'\">";
    const markup = html.replace(
      /<meta\b[^>]*>|<base\b[^>]*>|<(script|iframe|object|embed|template|noscript|svg)\b[^>]*>[\s\S]*?<\/\1>/gi,
      '',
    );
    await p.setContent(head + markup, { waitUntil: 'domcontentloaded' });
    const pre = await p
      .locator('pre')
      .evaluateAll((elements) => elements.slice(0, 20).map((el) => el.textContent?.slice(0, 220000) || ''));
    for (const [i, block] of pre.entries())
      if (stripMargins(block) !== block) {
        // Remove the margin only before layout in the isolated rendering.
        await p
          .locator('pre')
          .nth(i)
          .evaluate((el, cleaned) => {
            el.textContent = cleaned;
          }, stripMargins(block));
      }
    const blocks = await p.evaluate(() => {
      const scope = document.body;
      const items = Array.from(scope.querySelectorAll<HTMLElement>('p,blockquote,pre,li,h1,h2,h3,td')).filter(
        (e) =>
          !e.closest('header nav,aside,nav,footer,form,[aria-hidden=true]') &&
          e.getBoundingClientRect().width > 8,
      );
      const body = items.filter((el) => el.matches('p,blockquote,pre,td'));
      const lines = (body.length ? body : items.filter((el) => el.matches('li'))).map(
        (el) => el.textContent || '',
      );
      return {
        prose: (items.length ? lines : [scope.innerText]).join('\n\n').slice(0, 240000),
        headings: items
          .filter((e) => e.matches('h1,h2,h3'))
          .map((e) => e.innerText)
          .slice(0, 100),
      };
    });
    const reading = markdownPassage(markdown, src.excerpt, src.title);
    const confirmed =
      reading.snippet &&
      !reading.headline &&
      (await p.evaluate(
        (phrase) =>
          Array.from(document.querySelectorAll('p,li,pre,blockquote,td')).some((el) =>
            el.textContent?.replace(/\s+/g, ' ').includes(phrase),
          ),
        reading.snippet,
      ));
    const snippet = confirmed
      ? reading.snippet
      : clipPassage(blocks.prose.split(/\n\n/), src.excerpt, src.title);
    if (!snippet) {
      const heading = blocks.headings
        .map(clean)
        .find((h) => isTitle(h, src.title) && h.length <= 205 && h.split(' ').length <= 20);
      return heading ? { snippet: heading, method: 'excerpt', locator: 'Headline' } : none;
    }
    const fallback: Clip = { snippet, method: 'excerpt', locator: 'Source excerpt' };
    // Apply a local reading width to the matching publisher DOM range only.
    // Keep all letters, links and inline emphasis. Never draw generated words.
    const found = await p.evaluate((needle) => {
      for (const el of document.querySelectorAll<HTMLElement>('pre')) el.style.whiteSpace = 'normal';
      const win = window as unknown as Window & { find: (target: string) => boolean };
      const sel = getSelection();
      if (!sel) return false;
      let range = win.find(needle) && sel.rangeCount ? sel.getRangeAt(0) : undefined;
      if (!range || range.toString().replace(/\s+/g, ' ').trim() !== needle) {
        for (const root of document.querySelectorAll('p,blockquote,pre,td,li')) {
          const raw = root.textContent || '';
          const normalized = raw.replace(/\s+/g, ' ');
          const offset = normalized.indexOf(needle);
          if (offset === -1) continue;
          const words = Array.from(raw.matchAll(/\S+/g));
          let idx = 0,
            base = raw.trimStart() === raw ? 0 : 1;
          while (idx < words.length && base < offset) base += words[idx++][0].length + 1;
          const tail = words[idx + needle.split(' ').length - 1];
          if (!tail || !words[idx]) continue;
          const start = words[idx].index!,
            end = tail.index! + needle.split(' ').at(-1)!.length;
          const q = new Range(),
            walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
          let cursor = 0;
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const size = n.textContent?.length || 0;
            if (start >= cursor && start < cursor + size) q.setStart(n, start - cursor);
            if (end > cursor && end <= cursor + size) {
              q.setEnd(n, end - cursor);
              break;
            }
            cursor += size;
          }
          if (q.toString().replace(/\s+/g, ' ').trim() === needle) {
            range = q;
            break;
          }
        }
      }
      if (!range) return false;
      if (range.toString().replace(/\s+/g, ' ').trim() !== needle) return false;
      const original = range.startContainer.parentElement?.closest('p,blockquote,pre,li,td');
      const block = original ? (original.cloneNode(false) as HTMLElement) : document.createElement('article');
      block.append(range.cloneContents());
      if (block.textContent?.replace(/\s+/g, ' ').trim() !== needle) return false;
      document.body.replaceChildren(block);
      document.body.style.cssText = 'margin:0!important;padding:0!important;background:white!important';
      for (const el of [block, ...block.querySelectorAll<HTMLElement>('*')]) {
        el.style.setProperty('font-size', '23px', 'important');
        el.style.setProperty('line-height', '1.3', 'important');
        el.style.setProperty('white-space', 'normal', 'important');
        el.style.setProperty('text-transform', 'none', 'important');
        el.style.setProperty('color', '#111', 'important');
        el.style.setProperty('text-shadow', 'none', 'important');
        el.style.setProperty('background', 'transparent', 'important');
      }
      const cols = Math.min(480, Math.max(330, Math.round(42 * Math.sqrt(needle.length))));
      block.style.cssText +=
        ';display:block!important;position:static!important;box-sizing:border-box!important;margin:0!important;padding:9px 12px!important;width:' +
        cols +
        'px!important;max-width:none!important;overflow-wrap:anywhere!important;text-wrap:balance!important;text-align:left!important;border:0!important;';
      block.setAttribute('data-present-source', 'true');
      const chosen = new Range();
      chosen.selectNodeContents(block);
      sel.removeAllRanges();
      sel.addRange(chosen);
      const r = block.getBoundingClientRect();
      return (
        r.height > 25 &&
        r.height < 380 &&
        r.width > 160 &&
        r.right <= innerWidth &&
        r.top >= 0 &&
        r.bottom <= innerHeight
      );
    }, snippet);
    if (!found) return fallback;
    const crop = await p.locator('body > [data-present-source=true]').screenshot({ type: 'png' });
    await p.goto('about:blank');
    const image = await encode(p, crop, 'image/png', true).catch(() => undefined);
    return image
      ? { snippet, method: 'page', crop: image, locator: 'Source highlight · reflowed' }
      : fallback;
  });
}

async function firecrawl(url: string, signal: AbortSignal): Promise<CrawlPage> {
  const key = process.env.FIRECRAWL_API_KEY;
  if (!key) return {};
  const response = await fetch('https://api.firecrawl.dev/v2/scrape', {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      url,
      formats: [
        'markdown',
        'html',
        { type: 'screenshot', fullPage: false, viewport: { width: 900, height: 560 } },
      ],
      timeout: 8500,
      onlyMainContent: true,
    }),
  });
  if (!response.ok) return {};
  const raw = await response.json();
  return raw.success
    ? { html: raw.data?.html, screenshot: raw.data?.screenshot, markdown: raw.data?.markdown }
    : {};
}

export async function clipSource(src: ClipSource, signal: AbortSignal, supplied?: CrawlPage): Promise<Clip> {
  publicClipURL(src.url);
  signal.throwIfAborted();
  const timeout = AbortSignal.any([signal, AbortSignal.timeout(17000)]);
  const page = supplied ?? (await firecrawl(src.url, timeout).catch(() => ({}) as CrawlPage));
  let suppliedText: Clip = none;
  if (page.html) {
    const rendered = await htmlClip(page.html, src, timeout, page.markdown).catch(() => none);
    suppliedText = rendered;
    if (rendered.crop) return { ...rendered, method: 'firecrawl', locator: 'Firecrawl highlight · reflowed' };
  }
  let direct: Clip = none;
  try {
    const { bytes, type } = await download(src.url, timeout);
    if (type === 'application/pdf') direct = await pdfClip(bytes, src, timeout);
    if (type === 'text/html') direct = await htmlClip(bytes.toString('utf8'), src, timeout);
  } catch {
    /* No verified source is preferable to a simulated page. */
  }
  signal.throwIfAborted();
  if (direct.crop) return direct;

  const md = markdownPassage(page.markdown || '', src.excerpt, src.title);
  const body = [suppliedText, direct].find((c) => c.snippet && c.locator !== 'Headline')?.snippet;
  const snippet = body || md.snippet || suppliedText.snippet || direct.snippet;
  const headline = !!snippet && !body && (!md.snippet || md.headline);
  if (page.screenshot && snippet) {
    try {
      let bytes: Buffer, type: string;
      if (/^data:image\/(png|webp|jpeg);base64,/.test(page.screenshot) && page.screenshot.length < 8000000) {
        type = page.screenshot.split(';')[0].slice(5);
        bytes = Buffer.from(page.screenshot.split(',')[1], 'base64');
      } else {
        const result = await download(page.screenshot, timeout);
        bytes = result.bytes;
        type = result.type;
      }
      if (type.startsWith('image/')) {
        const crop = await isolated(timeout, (p) => encode(p, bytes, type));
        if (crop)
          return {
            snippet,
            crop,
            method: 'firecrawl',
            locator: headline ? 'Page header · headline below' : 'Page header · excerpt below',
          };
      }
    } catch {
      /* Preserve a real passage when image storage or decoding fails. */
    }
  }
  return snippet ? { snippet, method: 'excerpt', locator: headline ? 'Headline' : 'Source excerpt' } : none;
}
