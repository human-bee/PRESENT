// This observer records room state and event times; it does not submit any captions or tool requests.
export function observe({ name, kind, selector }) {
  if (self !== top) return;
  localStorage.setItem('present:name', name);
  const clock = () => performance.timeOrigin + performance.now();
  const events = [];
  const mark = (what, detail = {}) => events.push({ at: clock(), what, ...detail });
  const meter = { events };
  window.proof = meter;
  navigator.mediaDevices.enumerateDevices = async () => [
    { kind: 'audioinput', deviceId: 'fixture', label: 'PRESENT synthetic microphone', groupId: 'test' },
  ];
  const originalAudio = window.Audio,
    els = [];
  window.Audio = new Proxy(originalAudio, {
    construct(target, args) {
      const a = new target(...args);
      els.push(a);
      return a;
    },
  });
  const json = (s) => {
    try {
      return JSON.parse(s);
    } catch {
      return {};
    }
  };
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]]));
  const create = RTCPeerConnection.prototype.createDataChannel;
  RTCPeerConnection.prototype.createDataChannel = function (label, opts) {
    const c = create.call(this, label, opts);
    if (label !== 'oai-events') return c;
    this.addEventListener('track', async (ev) => {
      if (ev.track.kind !== 'audio') return;
      const context = new AudioContext({ sampleRate: 24000 });
      const source = context.createMediaStreamSource(new MediaStream([ev.track])),
        node = context.createScriptProcessor(2048, 1, 1),
        silent = context.createGain();
      silent.gain.value = 0;
      source.connect(node);
      node.connect(silent);
      silent.connect(context.destination);
      await context.resume();
      meter.audio = { context, source, node, silent };
      let tail = 0;
      node.onaudioprocess = (e) => {
        const data = e.inputBuffer.getChannelData(0);
        const energy = Math.sqrt(data.reduce((s, x) => s + x * x, 0) / data.length);
        const player = els.find((a) => a.srcObject?.getAudioTracks?.().includes(ev.track));
        const enabled = !!player && !player.paused && !player.muted && player.volume > 0;
        const at = clock() - (data.length / context.sampleRate) * 1000;
        if (energy > 0.003) {
          mark('agent-audio', { signal: at, enabled, rms: Math.round(energy * 10000) });
          tail = 4;
        }
        if (enabled && tail > 0) {
          tail--;
          const pcm = Int16Array.from(data, (x) => Math.round(Math.max(-1, Math.min(1, x)) * 32767));
          void window.savePCM({
            at,
            rate: context.sampleRate,
            pcm: btoa(String.fromCharCode(...new Uint8Array(pcm.buffer))),
          });
        }
      };
    });
    c.addEventListener('message', (m) => {
      const v = json(m.data),
        e = v.event ?? v,
        t = e.type,
        resp = e.response ?? {};
      if (t === 'session.started') {
        const session = v.session ?? {},
          agent = session.delegation?.responses;
        mark(t, { model: session.model, agent: agent?.model, tier: agent?.service_tier });
      } else if (t === 'session.input_transcript.delta' || t === 'session.output_transcript.delta')
        mark(t.includes('input') ? 'caption' : 'reply', { part: e.delta, start: e.start_ms, end: e.end_ms });
      else if (t === 'response.output_item.done' && e.item?.type === 'function_call') {
        mark('function', {
          id: e.item.call_id,
          name: e.item.name,
          args: json(e.item.arguments),
          bytes: e.item.arguments?.length,
          delegation: v.delegation_id,
        });
      } else if (t && !/delta/.test(t)) {
        const stats = {
          ...pick(resp, ['status', 'id', 'model', 'service_tier', 'usage']),
          delegation: v.delegation_id,
        };
        if (t === 'session.usage.updated')
          stats.stats = pick(v, [
            'usage',
            'input_tokens',
            'output_tokens',
            'total_tokens',
            'usage_delta',
            'total_usage',
            'session_usage',
            'tokens',
            'usage_details',
          ]);
        if (e.usage && !stats.usage) stats.usage = e.usage;
        if (v.usage && !stats.usage) stats.usage = v.usage;
        if (/usage/.test(t)) stats.structure = Object.keys(v);
        if (e.error) stats.error = String(e.error?.message ?? e.error).slice(0, 160);
        mark(t, stats);
      }
    });
    const send = c.send.bind(c);
    c.send = (payload) => {
      const m = json(payload),
        it = m.item ?? m.event?.item;
      if (it?.type === 'function_call_output') {
        const output = json(it.output);
        mark('tool-return', {
          id: it.call_id,
          failed: !!output?.error,
          error: output?.error?.slice?.(0, 190),
          bytes: it.output?.length,
        });
      }
      if (m.type === 'response.create' || m.type === 'session.instructions.append')
        mark('send-' + m.type, { bytes: payload.length });
      return send(payload);
    };
    return c;
  };
  const send = window.fetch.bind(window);
  window.fetch = async (...args) => {
    const route = new URL(args[0]?.url ?? args[0], location.href).pathname;
    if (!route.startsWith('/api/voice/') || route.endsWith('/heartbeat')) return send(...args);
    const req = json(args[1]?.body),
      key = crypto.randomUUID();
    const detail = {
      route,
      key,
      id: req.callId,
      tool: req.name,
      local: req.callId?.startsWith('local_'),
      command: req.arguments?.command,
      actor: req.actor,
    };
    if (req.name)
      detail.args = pick(req.arguments, [
        'command',
        'seconds',
        'side',
        'sideId',
        'target',
        'choice',
        'question',
        'text',
        'value',
        'action',
        'objectId',
        'claimId',
      ]);
    mark('http-send', detail);
    try {
      const res = await send(...args);
      mark('http-response', { ...detail, code: res.status });
      if (!res.ok && route.endsWith('/tool'))
        void res
          .clone()
          .json()
          .then((b) => mark('error', { ...detail, code: res.status, error: String(b.error).slice(0, 200) }))
          .catch(() => {});
      return res;
    } catch (e) {
      mark('error', { ...detail, error: e.message?.slice(0, 100) });
      throw e;
    }
  };
  meter.install = () => {
    const ed = window.__presentEditor;
    const target = () =>
      ed
        .getCurrentPageShapes()
        .filter((s) =>
          kind === 'timer'
            ? s.props.kind === 'timer'
            : kind === 'poll'
              ? s.props.data?.state?.poll === true
              : s.props.data?.capability === 'activity-stage',
        );
    meter.center = () => {
      const sh = target()[0];
      if (!sh) return false;
      const b = ed.getShapePageBounds(sh.id);
      const zoom = Math.min(1.43, (innerWidth - 180) / b.w, (innerHeight - 282) / b.h);
      ed.setCamera({ x: innerWidth / 2 / zoom - b.center.x, y: (innerHeight / 2 - 42) / zoom - b.center.y });
      return true;
    };
    meter.state = () => {
      const shapes = target(),
        sh = shapes[0];
      if (!sh) return null;
      const d = sh.props.data;
      const result = { id: sh.id, count: shapes.length, objects: ed.getCurrentPageShapes().length };
      if (kind === 'timer')
        return { ...result, ...pick(d, ['durationMs', 'endsAt', 'remainingMs', 'agenda']) };
      if (kind === 'poll') {
        const s = d.state;
        return {
          ...result,
          question: s.question,
          options: s.options,
          closed: s.closed,
          votes: Object.fromEntries(
            Object.entries(s)
              .filter(([k, v]) => k.startsWith('vote:') && typeof v === 'number')
              .sort(),
          ),
        };
      }
      const a = ed.store
        .get('document:document')
        ?.meta?.present?.roomOS?.activities?.find((x) => x.id === d.activityId);
      if (!a) return null;
      return {
        ...result,
        topic: a.topic,
        ambient: a.ambient,
        autoResearch: a.autoResearch,
        scores: a.sides.map((s) => s.manualScore ?? 0),
        claims: a.claims
          .filter((c) => c.epoch === a.epoch)
          .map((c) => ({
            ...pick(c, ['id', 'text', 'review', 'version']),
            side: a.sides.findIndex((s) => s.id === c.sideId),
          })),
      };
    };
    const root = () => document.querySelector(selector);
    meter.visual = () => {
      const el = root();
      if (!el) return null;
      const rect = el.getBoundingClientRect();
      return {
        visible:
          rect.width > 0 &&
          rect.height > 0 &&
          rect.bottom > 0 &&
          rect.top < innerHeight &&
          rect.right > 0 &&
          rect.left < innerWidth,
        ...el.dataset,
        votes: [...el.querySelectorAll('[data-votes]')].map((e) => [
          e.dataset.optionIndex,
          Number(e.dataset.votes),
        ]),
        text: el.innerText?.replace(/\s+/g, ' ').slice(0, 480),
      };
    };
    const painted = (s) => {
      const v = meter.visual();
      if (!v?.visible) return false;
      if (kind === 'timer') return Number(v.durationMs) === s.durationMs && String(!!s.endsAt) === v.running;
      if (kind === 'poll')
        return (
          v.question === s.question &&
          v.closed === String(s.closed) &&
          Number(v.total) === Object.keys(s.votes).length &&
          v.votes.every(([i, n]) => Object.values(s.votes).filter((k) => k === Number(i)).length === n)
        );
      return (
        Number(v.claims) === s.claims.length &&
        v.forScore == s.scores[0] &&
        v.againstScore == s.scores[1] &&
        Number(v.disputed) === s.claims.filter((c) => c.review === 'disputed').length
      );
    };
    let last = '';
    const watch = (source) => {
      const state = meter.state(),
        signature = JSON.stringify(state);
      if (!state || last === signature) return;
      last = signature;
      mark('store', { source, state });
      const deadline = clock() + 1600;
      function paint() {
        if (last !== signature) return;
        const matched = painted(state);
        if (!matched && clock() < deadline) {
          requestAnimationFrame(paint);
          return;
        }
        requestAnimationFrame(() => {
          if (last !== signature) return;
          mark(matched ? 'frame' : 'unverified-frame', { state, source, visual: meter.visual() });
        });
      }
      requestAnimationFrame(paint);
    };
    ed.store.listen(({ source }) => watch(source), { scope: 'document' });
    watch('initial');
  };
}
