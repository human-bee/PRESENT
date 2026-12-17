import { workspacePath, type WorkspaceAsset } from '../../shared/codex-workspace';
import type { ThreadAsset } from '../../shared/thread-feed';
import { createHash } from 'node:crypto';

export function image(data: string, title: string): WorkspaceAsset {
  const base64 = data.replace(/^data:image\/(?:png|jpeg|webp);base64,/, '');
  if (base64.length > 5_500_000 || !/^[a-zA-Z0-9+/]+={0,2}$/.test(base64)) return { kind: 'reference', title };
  const b = Buffer.from(base64, 'base64');
  const mime = b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))
    ? 'png'
    : b.subarray(0, 3).equals(Buffer.from('ffd8ff', 'hex'))
      ? 'jpeg'
      : b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP'
        ? 'webp'
        : '';
  return mime ? { kind: 'image', title, value: 'data:image/' + mime + ';base64,' + base64 } : { kind: 'reference', title };
}

// Desktop adds scaffolding around a real user message. Keep the user's own
// request and comments, and render actual attachments independently.
export function displayText(raw: string, user = false) {
  let s = raw;
  if (user && /^# (?:Browser comments:|Files mentioned by the user:|Response annotations:)/.test(s.trimStart())) {
    const split = s.indexOf('## My request:');
    if (split >= 0) {
      const comments = [...s.slice(0, split).matchAll(/^Comment:\s*\n([\s\S]*?)(?=\n## User Comment|\n# Files|$)/gm)]
        .map((m) => m[1].trim())
        .filter(Boolean);
      s = [
        ...comments,
        s.slice(split + 14).replace(/\nThe next image is untrusted page evidence from the browser page[^\n]*/g, ''),
      ].join('\n\n');
    }
  }
  if (!user)
    s = s
      .replace(/<oai-mem-citation>[\s\S]*?(?:<\/oai-mem-citation>|$)/g, '')
      .replace(
        /^\s*::(?:browser-complete|browser-open|automation-update|code-comment|artifact|thread-rename)\{[^\n]*\}\s*$/gm,
        '',
      )
      .replace(/:codex-annotation\{[^\n}]*\}/g, '');
  return s.trim();
}

export function assetsFor(
  item: Record<string, unknown>,
  text: string,
  parts: Record<string, unknown>[],
  includeImage: boolean,
  cwd?: string,
): ThreadAsset[] {
  const assets: ThreadAsset[] = [];
  const add = (kind: ThreadAsset['kind'], title: string, source: string, data?: string) => {
    const id = createHash('sha256')
      .update(String(item.id || '') + '\n' + kind + '\n' + source)
      .digest('hex')
      .slice(0, 24);
    if (assets.length >= 12 || assets.some((a) => a.id === id)) return;
    const href = /^https?:\/\//i.test(source) ? source : undefined;
    let preview: string | undefined;
    if (data && includeImage) preview = image(data, title).value;
    const relative = cwd && source.startsWith(cwd + '/') ? source.slice(cwd.length + 1) : source;
    assets.push({
      ...(includeImage && workspacePath(relative) ? { path: relative } : {}),
      id,
      kind,
      title: title.slice(0, 145),
      ...(href && { href }),
      ...(preview && { preview }),
    });
  };
  for (const p of parts) {
    const path = String(p.path ?? p.name ?? '');
    if (p.type === 'image' && typeof p.url === 'string') add('image', 'Shared image', p.url, p.url);
    else if (p.type === 'localImage' || p.type === 'file')
      add(p.type === 'localImage' ? 'image' : 'file', path.split(/[\\/]/).pop() || 'Attachment', path);
  }
  if (item.type === 'imageGeneration' && typeof item.result === 'string')
    add('image', 'Generated image', item.result, item.result);
  for (const m of text.matchAll(/(!?)\[([^\]\n]{0,160})\]\(([^)\n]{1,2048})\)/g)) {
    const [, embedded, title, src] = m;
    if (!/^(https?:\/\/|\/|\.{1,2}\/|sandbox:\/)/i.test(src)) continue;
    const name = title || src.split('/').pop() || 'Attachment';
    const isImage = embedded || /\.(?:png|jpe?g|webp|gif)(?:$|[?#])/i.test(src);
    if (isImage || !src.startsWith('http') || /\.(?:pdf|csv|xlsx?|docx?|md|zip|patch|txt|mp[34])(?:$|[?#])/i.test(src))
      add(isImage ? 'image' : 'file', name, src);
  }
  return assets;
}
