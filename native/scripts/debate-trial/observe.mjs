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

// Receive real UI changes, including the ambient interpreter, from the editor.
// Framing and scrolling are local view state, never a substitute for a widget action.
export function installPolicy() {
  const m = window.proof,
    ed = window.__presentEditor;
  const stamp = () => performance.timeOrigin + performance.now();
  const key = (s) =>
    s.props.kind === 'timer'
      ? 'timer'
      : s.props.data?.state?.poll
        ? 'poll'
        : s.props.data?.capability === 'activity-stage'
          ? 'debate'
          : s.props.data?.capability === 'debate-research'
            ? 'research'
            : 'other';
  const selector = {
    timer: '[data-testid="agenda-timer"]',
    poll: '[data-testid="poll"]',
    debate: '[data-debate-edition]',
    research: '[data-testid="debate-research"]',
  };
  const all = () => ed.getCurrentPageShapes().sort((a, b) => a.id.localeCompare(b.id));
  const get = (k) => all().find((s) => key(s) === k);
  const node = (s, sel = selector[key(s)]) => document.getElementById(s.id)?.querySelector(sel);
  const visible = (el) => {
    const r = el?.getBoundingClientRect();
    return (
      !!r &&
      r.width > 0 &&
      r.height > 0 &&
      r.bottom > 0 &&
      r.top < innerHeight &&
      r.right > 0 &&
      r.left < innerWidth
    );
  };
  const counts = (s) => s?.options.map((_, i) => Object.values(s.votes).filter((v) => v === i).length) || [];
  const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]]));
  m.state = () => {
    const t = get('timer'),
      p = get('poll'),
      d = get('debate'),
      r = get('research'),
      px = p?.props.data.state;
    const os = ed.store.get('document:document')?.meta?.present?.roomOS;
    const a = d && os?.activities?.find((r) => r.id === d.props.data.activityId);
    const result = {
      ids: all().map((s) => s.id),
      kinds: all().map(key),
      timer: t
        ? { id: t.id, title: t.props.title, ...pick(t.props.data, ['durationMs', 'remainingMs', 'endsAt']) }
        : null,
      poll: px
        ? {
            id: p.id,
            ...pick(px, ['question', 'options', 'closed', 'endsAt', 'version']),
            votes: Object.fromEntries(
              Object.entries(px)
                .filter(([k, v]) => k.startsWith('vote:') && typeof v === 'number')
                .sort(),
            ),
          }
        : null,
      debate: a
        ? {
            id: d.id,
            activityId: a.id,
            binding: d.meta.debateAudience,
            active: os.activeId === a.id,
            ...pick(a, ['topic', 'ambient', 'autoResearch', 'epoch']),
            sides: a.sides.map((s) => s.name),
            scores: a.sides.map((s) => s.manualScore ?? 0),
            utterances: a.utterances
              .filter((u) => u.epoch === a.epoch)
              .map((u) =>
                pick(u, [
                  'id',
                  'text',
                  'speakerId',
                  'source',
                  'at',
                  'extraction',
                  'error',
                  'model',
                  'elapsedMs',
                ]),
              ),
            claims: a.claims
              .filter((c) => c.epoch === a.epoch)
              .map((c) => ({
                ...pick(c, [
                  'id',
                  'text',
                  'origin',
                  'quote',
                  'review',
                  'speakerId',
                  'version',
                  'utteranceId',
                ]),
                side: a.sides.find((s) => s.id === c.sideId)?.name || null,
              })),
            observations:
              a.observations
                ?.filter((o) => o.source?.epoch === a.epoch)
                .map((o) => pick(o, ['id', 'kind', 'text', 'sideId'])) ?? [],
          }
        : null,
      research: r ? { id: r.id, title: r.props.title, data: r.props.data } : null,
    };
    if (px) result.poll.counts = counts(result.poll);
    return result;
  };
  m.visual = () => {
    const widgets = all().map((s) => {
      const kind = key(s),
        el = node(s);
      const detail = { id: s.id, kind, visible: visible(el), ...el?.dataset };
      if (kind === 'poll' && el)
        detail.votes = [...el.querySelectorAll('[data-votes]')].map((e) => [
          e.dataset.optionIndex,
          +e.dataset.votes,
        ]);
      if (kind === 'debate' && el) {
        const pulse = node(s, '[data-testid="debate-audience"]');
        detail.audience = { visible: visible(pulse), ...pulse?.dataset };
        detail.records = [...el.querySelectorAll('.db-record .db-citation q')].map((q) =>
          q.textContent.trim(),
        );
      }
      if (kind === 'research' && el) {
        detail.text = el.innerText?.replace(/\s+/g, ' ').slice(0, 2000);
        detail.links = [...el.querySelectorAll('a[href]')]
          .map((u) => ({ text: u.textContent.trim().slice(0, 150), href: u.href }))
          .slice(0, 20);
      }
      return detail;
    });
    return {
      visible: ['timer', 'poll', 'debate'].every((k) => widgets.some((w) => w.kind === k && w.visible)),
      widgets,
    };
  };
  m.matched = (s, vs) => {
    if (!s.timer || !s.poll || !s.debate || !vs.visible) return false;
    const t = vs.widgets.find((w) => w.id === s.timer.id),
      p = vs.widgets.find((w) => w.id === s.poll.id),
      d = vs.widgets.find((w) => w.id === s.debate.id);
    if (
      !t?.visible ||
      t.durationMs != s.timer.durationMs ||
      t.running !== String(s.timer.endsAt != null && s.timer.endsAt > Date.now())
    )
      return false;
    if (
      !p?.visible ||
      p.question !== s.poll.question ||
      p.closed !== String(s.poll.closed) ||
      p.total != Object.keys(s.poll.votes).length ||
      p.votes.length !== s.poll.options.length ||
      p.votes.some(([i, n]) => s.poll.counts[+i] !== n)
    )
      return false;
    if (
      !d?.visible ||
      d.forScore != s.debate.scores[0] ||
      d.againstScore != s.debate.scores[1] ||
      d.claims != s.debate.claims.length
    )
      return false;
    const compact = (x) => x.replace(/\s+/g, ' ').trim();
    if (!s.debate.claims.every((c) => d.records.some((x) => compact(x) === compact(c.text)))) return false;
    const a = d.audience;
    if (
      !a?.visible ||
      a.counts !== s.poll.counts.join(',') ||
      a.closed !== String(s.poll.closed) ||
      a.simulated !== 'true' ||
      a.pollId !== s.poll.id
    )
      return false;
    return true;
  };
  m.center = (kind = 'main', transition = 0) => {
    const objs = all().filter(
      (s) =>
        kind === 'all' || (kind === 'main' ? ['timer', 'poll', 'debate'].includes(key(s)) : key(s) === kind),
    );
    const boxes = objs.map((s) => ed.getShapePageBounds(s.id)).filter(Boolean);
    if (!boxes.length) return false;
    const x = Math.min(...boxes.map((b) => b.x)),
      y = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - x,
      h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
    const z = Math.min(1.16, (innerWidth - 112) / w, (innerHeight - 258) / h);
    ed.setCamera(
      { x: innerWidth / 2 / z - x - w / 2, y: (innerHeight / 2 - 44) / z - y - h / 2, z },
      transition ? { animation: { duration: transition } } : {},
    );
    m.events.push({ what: 'camera', kind, at: stamp() });
    return true;
  };
  m.arrange = () => {
    // Initial synthetic operator action only: dimensions and layout of UI-created shapes.
    const places = [
      [get('timer'), 1210, 0, 760, 394],
      [get('poll'), 1210, 420, 760, 500],
      [get('debate'), 0, 0, 1180, 920],
    ];
    ed.updateShapes(places.map(([s, x, y, w, h]) => ({ id: s.id, type: s.type, x, y, props: { w, h } })));
    ed.selectNone();
    m.center();
  };
  const note = (what, state, extra) => m.events.push({ at: stamp(), what, state, ...extra });
  let signature = '',
    claimKey = '';
  const watch = () => {
    const state = m.state(),
      sig = JSON.stringify(state);
    if (signature === sig) return;
    signature = sig;
    note('store', state);
    const deadline = stamp() + 1500;
    function sample() {
      if (sig !== signature) return;
      const v = m.visual(),
        ok = m.matched(state, v);
      if (!ok && stamp() < deadline) {
        requestAnimationFrame(sample);
        return;
      }
      const last = state.debate?.claims.at(-1)?.id;
      if (ok && last && last !== claimKey) {
        claimKey = last;
        const box = document.querySelector('.room-activity-debate .activity-body');
        const rounds = document.querySelector('.db-minutes');
        if (box && rounds) {
          const top = box.getBoundingClientRect(),
            b = rounds.getBoundingClientRect();
          if (b.bottom > top.bottom)
            box.scrollTop += Math.ceil(((b.bottom - top.bottom) * box.offsetHeight) / top.height) + 8;
        }
      }
      requestAnimationFrame(() => {
        if (sig !== signature) return;
        const next = m.visual();
        note(m.matched(state, next) ? 'frame' : 'unverified-frame', state, { visual: next });
      });
    }
    requestAnimationFrame(sample);
  };
  ed.store.listen(watch, { scope: 'document' });
  watch();
}
