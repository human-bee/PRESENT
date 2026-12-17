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
    if (route.endsWith('/transcript'))
      Object.assign(detail, {
        role: req.arguments?.role,
        captionId: req.arguments?.id,
        text: req.arguments?.text,
      });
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
}

export function monitor() {
  const ed = window.__presentEditor,
    m = window.proof;
  const now = () => performance.timeOrigin + performance.now();
  const snap = () => {
    const all = ed.getCurrentPageShapes();
    const meta = ed.store.get('document:document')?.meta?.present;
    const nodes = all
      .filter((s) => s.type === 'present-widget' && s.props.data.capability === 'assembly')
      .map((s) => s.props.data.part)
      .sort((a, b) => a.step - b.step);
    const locations = nodes.filter((s) => s.kind === 'room').length;
    const visible = nodes
      .filter((n) => {
        const e = [...document.querySelectorAll('[data-assembly]')].find(
          (e) => e.dataset.key === n.key && e.dataset.changed === n.source,
        );
        if (!e) return false;
        const b = e.getBoundingClientRect();
        return (
          b.width > 5 &&
          b.height > 5 &&
          b.y < innerHeight &&
          b.bottom > 0 &&
          b.x < innerWidth &&
          b.right > 0 &&
          e.innerText.trim().length > 0
        );
      })
      .map((n) => n.key);
    return {
      shapes: all.length,
      activities: meta?.roomOS?.activities?.length ?? 0,
      captions: meta?.transcript?.length ?? 0,
      assets: ed.getAssets().length,
      nodes,
      ids: all.map((s) => s.id).sort(),
      visible,
      locations,
      drawn: Number(document.querySelector('[data-testid=dungeon-map]')?.dataset.locations) || 0,
    };
  };
  m.snap = snap;
  m.frames = [];
  let signature = '';
  function change() {
    const state = snap(),
      sig = JSON.stringify(state.nodes);
    if (signature === sig) return;
    signature = sig;
    const store = now();
    function check() {
      if (signature !== sig) return;
      const v = snap();
      if ((v.visible.length < v.nodes.length || v.drawn !== v.locations) && now() - store < 1250) {
        requestAnimationFrame(check);
        return;
      }
      requestAnimationFrame(() => {
        if (sig === signature) m.frames.push({ store, at: now(), ...snap() });
      });
    }
    requestAnimationFrame(check);
  }
  ed.store.listen(change, { scope: 'document' });
  change();
}
