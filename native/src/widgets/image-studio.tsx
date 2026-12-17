import { useEffect, useState } from 'react';
import { getIndexAbove, useEditor, useValue } from 'tldraw';
import type { JsonObject } from '@tldraw/utils';
import type { ClassicShape } from '../../shared/classic-shapes';
import {
  studioModel,
  studioModels,
  studioImage,
  sizesFor,
  supportsReference,
  frameSizes,
  type StudioModel,
  type StudioImage,
} from '../../shared/studio';
import { imageToRecords } from '../../shared/tldraw-adapter';
import { makeObject } from '../../shared/room';
import { useWidgetRuntime } from '../tldraw/widget-runtime';
import { findOpenPosition } from '../tldraw/placement';

const string = (v: unknown) => (typeof v === 'string' ? v : '');
const legacy: Record<string, StudioModel> = {
  'google-nano-banana-2': 'gemini-3.1-flash-image',
  'openai-gpt-image-1_5-high': 'gpt-image-1.5',
  'xai-grok-imagine-image': 'grok-imagine-image-2.0',
  'fal-flux-2-dev-flash': 'fal-ai/flux-2/flash',
};
function readHistory(value: unknown) {
  return Array.isArray(value)
    ? value
        .flatMap((row) => {
          const actual = studioImage.safeParse(row);
          return actual.success ? [actual.data] : [];
        })
        .slice(0, 8)
    : [];
}
export function ImageStudio({
  shape,
  patch,
}: {
  shape: ClassicShape<'custom'>;
  patch: (value: JsonObject) => void;
}) {
  const editor = useEditor();
  const { roomId, selfId } = useWidgetRuntime();
  const state = shape.props.state ?? {};
  const infographic = shape.props.name === 'InfographicWidget';
  const [available, setAvailable] = useState<StudioModel[]>([]);
  const old = string(state.model);
  const [model, setModel] = useState<StudioModel>(
    () => studioModel.safeParse(old).data ?? (Object.hasOwn(legacy, old) ? legacy[old] : 'gpt-image-2'),
  );
  const [prompt, setPrompt] = useState(string(state.prompt));
  const [style, setStyle] = useState(string(state.style) || (infographic ? 'Editorial diagram' : 'Natural'));
  const [quality, setQuality] = useState(
    ['low', 'medium', 'high'].includes(string(state.quality)) ? string(state.quality) : 'low',
  );
  const [resolution, setResolution] = useState('1K');
  const [ratio, setRatio] = useState(string(state.aspectRatio) || (infographic ? '16:9' : '1:1'));
  const [reference, setReference] = useState('');
  const [ground, setGround] = useState(false);
  const [auto, setAuto] = useState(false);
  const [working, setWorking] = useState(false);
  const [message, setMessage] = useState('');
  const [chosen, choose] = useState(0);
  const drafts = readHistory(state.studioHistory);
  const current = drafts[chosen] ?? drafts[0];
  const refs = useValue(
    'Studio references',
    () =>
      editor
        .getCurrentPageShapes()
        .filter((s) => s.type === 'image')
        .flatMap((sh) => {
          const asset = sh.props.assetId && editor.getAsset(sh.props.assetId);
          return asset?.type === 'image' && asset.props.src?.startsWith('/api/assets/')
            ? [{ id: sh.id.slice(6), name: asset.props.name }]
            : [];
        }),
    [editor],
  );
  useEffect(() => {
    const abort = new AbortController();
    void fetch('/api/instruments/models', { signal: abort.signal })
      .then((r) => r.json())
      .then((r) => {
        if (Array.isArray(r.models))
          setAvailable(r.models.filter((m: unknown) => studioModel.safeParse(m).success));
      })
      .catch(() => {
        if (!abort.signal.aborted) setMessage('Image providers are unavailable here.');
      });
    return () => abort.abort();
  }, []);
  function place(image: StudioImage) {
    const target = editor.getShapePageBounds(shape);
    if (!target || editor.getIsReadonly()) return;
    const factor = 512 / Math.max(image.width, image.height);
    const rect = {
      x: target.maxX + 28,
      y: target.y,
      w: Math.max(80, Math.round(image.width * factor)),
      h: Math.max(60, Math.round(image.height * factor)),
    };
    const at = findOpenPosition(
      rect,
      editor.getCurrentPageShapes().flatMap((s) => editor.getShapePageBounds(s) ?? []),
    );
    const item = makeObject('image', selfId, at, {
      src: image.src,
      mimeType: image.mime,
      imageWidth: image.width,
      imageHeight: image.height,
      provenance: { model: image.model, prompt: image.prompt, generatedAt: image.at },
    });
    const records = imageToRecords(
      { ...item, kind: 'image', title: image.prompt.slice(0, 98), w: rect.w, h: rect.h },
      {
        parentId: editor.getCurrentPageId(),
        index: getIndexAbove(editor.getCurrentPageShapesSorted().at(-1)?.index),
      },
    );
    editor.markHistoryStoppingPoint('Place a generated draft');
    editor.store.put(records);
    setMessage('Placed next to the studio.');
    return item.id;
  }
  async function generate() {
    if (working || !prompt.trim()) return;
    setMessage('Generating one image…');
    setWorking(true);
    const settings = { model, quality, aspectRatio: ratio, resolution, style, prompt };
    patch(settings);
    try {
      const r = await fetch('/api/instruments/image', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          roomId,
          requestId: crypto.randomUUID(),
          id: shape.id.slice(6),
          model,
          quality,
          ratio,
          resolution,
          style,
          prompt: infographic
            ? 'Design a readable, accurate infographic using only this supplied information. ' + prompt
            : prompt,
          reference: reference || undefined,
          grounding: model.startsWith('gemini') && ground,
        }),
        signal: AbortSignal.timeout(130000),
      });
      const reply = await r.json();
      if (!r.ok) throw Error(reply.error || 'Could not create the image.');
      const result = studioImage.parse(reply),
        latest = editor.getShape<ClassicShape<'custom'>>(shape.id);
      if (latest?.type !== 'custom' || editor.getIsReadonly()) return;
      const history = [result, ...readHistory(latest.props.state?.studioHistory)].slice(0, 8);
      while (history.length > 1 && new TextEncoder().encode(JSON.stringify(history)).length > 17000)
        history.pop();
      patch({ studioHistory: history });
      choose(0);
      setMessage('Draft saved.');
      if (auto) place(result);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Image generation failed.');
    } finally {
      setWorking(false);
    }
  }
  return (
    <section className="image-studio" aria-label={infographic ? 'Infographic studio' : 'Image studio'}>
      {current && (
        <>
          <img src={current.src} alt={current.prompt} />
          <div className="instrument-actions">
            <button type="button" onClick={() => place(current)}>
              Place on canvas
            </button>
            <button type="button" onClick={() => setPrompt(current.prompt.slice(0, 2200))}>
              Reuse prompt
            </button>
            <select
              aria-label="Draft history"
              value={chosen}
              onChange={(e) => choose(Number(e.target.value))}
            >
              {drafts.map((image, i) => (
                <option value={i} key={image.at}>
                  Draft {drafts.length - i} · {image.width}×{image.height}
                </option>
              ))}
            </select>
          </div>
        </>
      )}
      <label>
        {infographic ? 'Facts and layout' : 'Image prompt'}
        <textarea
          rows={3}
          value={prompt}
          maxLength={2200}
          placeholder={
            infographic ? 'Compare the four teams, using these numbers…' : 'Describe the image you want…'
          }
          onBlur={() => {
            if (prompt !== state.prompt) patch({ prompt });
          }}
          onChange={(e) => setPrompt(e.target.value)}
        />
      </label>
      <div className="studio-grid">
        <label>
          Model
          <select
            value={model}
            onChange={(e) => {
              setModel(studioModel.parse(e.target.value));
              setReference('');
              setResolution('1K');
            }}
          >
            {Object.entries(studioModels).map(([id, label]) => (
              <option key={id} value={id} disabled={!available.includes(id as StudioModel)}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Style
          <input value={style} maxLength={80} onChange={(e) => setStyle(e.target.value)} />
        </label>
        <label>
          Aspect ratio
          <select value={ratio} onChange={(e) => setRatio(e.target.value)}>
            {frameSizes.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
        </label>
        {model.startsWith('gpt-') ? (
          <label>
            Quality
            <select value={quality} onChange={(e) => setQuality(e.target.value)}>
              {['low', 'medium', 'high'].map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        ) : (
          <label>
            Resolution
            <select value={resolution} onChange={(e) => setResolution(e.target.value)}>
              {sizesFor(model).map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
        )}
      </div>
      {supportsReference(model) && (
        <label>
          Reference
          <select value={reference} onChange={(e) => setReference(e.target.value)}>
            <option value="">New image</option>
            {refs.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name.slice(0, 50)}
              </option>
            ))}
          </select>
        </label>
      )}
      {model.startsWith('gemini') && (
        <label>
          <input type="checkbox" checked={ground} onChange={(e) => setGround(e.target.checked)} /> Ground with
          Google Search
        </label>
      )}
      <label>
        <input type="checkbox" checked={auto} onChange={(e) => setAuto(e.target.checked)} /> Place each result
        on the canvas
      </label>
      <button
        className="primary"
        type="button"
        disabled={working || !available.includes(model) || !prompt.trim()}
        onClick={() => void generate()}
      >
        {working ? 'Generating…' : reference ? 'Revise image' : 'Generate image'}
      </button>
      <small role="status">
        {message ||
          (!available.includes(model)
            ? 'Provider key unavailable. Choose a configured model.'
            : 'Uses the selected provider. Prompts and drafts are shared in this room.')}
      </small>
    </section>
  );
}
