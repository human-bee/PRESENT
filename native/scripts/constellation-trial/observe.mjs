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
// Framing is local. The app owns content, scrolling, semantic focus and disclosure.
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
          : s.props.data?.capability === 'activity-piece'
            ? 'piece'
            : s.props.data?.capability === 'debate-research'
              ? 'research'
              : s.props.data?.capability === 'debate-source'
                ? 'clippings'
                : 'other';
  const selector = {
    clippings: '[data-testid=canvas-source]',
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
    if (!r || r.width <= 0 || r.height <= 0) return false;
    let xmin = 0,
      ymin = 0,
      xmax = innerWidth,
      ymax = innerHeight;
    for (let p = el.parentElement; p && p.tagName !== 'BODY'; p = p.parentElement) {
      const css = getComputedStyle(p);
      if (css.visibility === 'hidden' || css.display === 'none') return false;
      if (css.overflowX === 'visible' && css.overflowY === 'visible') continue;
      const bounds = p.getBoundingClientRect();
      if (css.overflowX !== 'visible') {
        xmin = Math.max(xmin, bounds.left);
        xmax = Math.min(xmax, bounds.right);
      }
      if (css.overflowY !== 'visible') {
        ymin = Math.max(ymin, bounds.top);
        ymax = Math.min(ymax, bounds.bottom);
      }
      if (xmax <= xmin || ymax <= ymin) return false;
    }
    return r.bottom > ymin && r.top < ymax && r.right > xmin && r.left < xmax;
  };
  // Do not duplicate large screenshots in every polling sample, frame check or serialized trace.
  // Compare same-length but different media using a stable noncryptographic checksum.
  const counts = (s) => s?.options.map((_, i) => Object.values(s.votes).filter((v) => v === i).length) || [];
  const checks = new Map();
  function lightData(data) {
    const source = data?.state?.sources;
    if (!source?.length) return data;
    const sources = source.map((s) => {
      if (!s.clip?.crop || typeof s.clip.crop !== 'string') return s;
      const { crop, ...meta } = s.clip;
      if (crop.length <= 2048 && !crop.startsWith('data:')) return s;
      let checksum = checks.get(crop);
      if (!checksum) {
        let h = 0x811c9dc5;
        for (let i = 0; i < crop.length; i++) {
          h ^= crop.charCodeAt(i);
          h = Math.imul(h, 16777619);
        }
        checksum = ('00000000' + (h >>> 0).toString(16)).slice(-8);
        if (checks.size > 14) checks.clear();
        checks.set(crop, checksum);
      }
      return { ...s, clip: { ...meta, crop: 'inline:' + crop.length + ':' + checksum } };
    });
    return { ...data, state: { ...data.state, sources } };
  }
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
            questions: (a.questions || [])
              .filter((q) => q.epoch === a.epoch)
              .map((q) => pick(q, ['id', 'text', 'at', 'utteranceId'])),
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
                  'questionId',
                  'insight',
                ]),
                side: a.sides.find((s) => s.id === c.sideId)?.name || null,
              })),
            observations:
              a.observations
                ?.filter((o) => o.source?.epoch === a.epoch)
                .map((o) => pick(o, ['id', 'kind', 'text', 'sideId'])) ?? [],
          }
        : null,
      research: r ? { id: r.id, title: r.props.title, data: lightData(r.props.data) } : null,
    };
    if (px) result.poll.counts = counts(result.poll);
    return result;
  };
  // A drawing can contain multiple unrelated controls. Scope every face to its own native id.
  const orbitView = (root) => {
    const s = m.state(),
      claims = s.debate?.claims ?? [],
      questions = s.debate?.questions ?? [];
    const liveShapes = all();
    const faces = new Map();
    for (const shape of liveShapes) {
      const owner = document.getElementById(shape.id);
      const el = owner?.matches('[data-orbit]') ? owner : owner?.querySelector('[data-orbit]');
      if (el) faces.set(shape.id, el);
    }
    const find = (k) => [...faces.values()].find((el) => el.dataset.orbit === k);
    const rect = (el) => {
      if (!visible(el)) return null;
      const b = el.getBoundingClientRect();
      return [b.x, b.y, b.width, b.height].map(Math.round);
    };
    const pieces = [...faces.entries()].map(([id, el]) => ({
      id,
      key: el.dataset.key,
      kind: el.dataset.orbit,
      mode: el.dataset.mode,
      visible: visible(el),
      rect: rect(el),
    }));
    const stage = faces.get(s.debate?.id) ?? root;
    const board = stage.querySelector('[data-for-score]');
    const clock = faces.get(s.timer?.id)?.querySelector('[data-testid=orbit-clock]');
    const poll = faces.get(s.poll?.id)?.querySelector('[data-testid=orbit-ballot]');
    const diagram = find('diagram')?.querySelector('[data-testid=live-diagram]');
    const sources = [...faces.values()].filter((x) => x.dataset.orbit === 'source');
    const sourceDetail = sources.map((el) => el.querySelector('[data-testid=source-detail]')).find(Boolean);
    const claimDetail = document.querySelector('[data-orbit=claim] [data-testid=claim-detail]');
    const clips = sourceDetail ? [sourceDetail] : sources;
    const crop = clips
      .map((el) => el.querySelector('[data-testid=source-crop]'))
      .find((el) => visible(el) && el.complete && el.naturalWidth > 0);
    const snippet = clips
      .map((el) => el.querySelector('[data-testid=source-snippet]'))
      .find((el) => visible(el) && el.textContent.trim());
    const links = sources.flatMap((el) =>
      [...el.querySelectorAll('a[href]')]
        .filter((e) => e.href.startsWith('https://'))
        .map((e) => ({ href: e.href, text: e.innerText?.slice(0, 120) })),
    );
    const questionsDOM = [...faces.values()].flatMap((el) => [
      ...el.querySelectorAll('[data-testid=live-question]'),
    ]);
    const q = questionsDOM.find((el) => el.dataset.questionId === questions.at(-1)?.id);
    const supportCount = s.poll?.counts.reduce((acc, n) => acc + n, 0) ?? 0;
    const records = [],
      supports = [];
    for (const [shapeId, el] of faces) {
      if (el.dataset.orbit !== 'claim') continue;
      const claimNode = el.querySelector('[data-claim-text]'),
        id = claimNode?.dataset.claimText;
      const c = claims.find((item) => item.id === id);
      const tally = el.querySelector('[data-support]');
      const side = s.debate?.sides.indexOf(c?.side) ?? -1;
      const expectedVotes = side < 0 ? null : s.poll?.counts[side];
      const expected =
        side < 0 ? null : supportCount ? Math.round((expectedVotes * 1000) / supportCount) / 10 : 0;
      const score = tally ? Number(tally.dataset.support) : null;
      const matched =
        !!c &&
        expected !== null &&
        score === expected &&
        Number(tally?.dataset.votesForSide) === expectedVotes &&
        Number(tally?.dataset.voteTotal) === supportCount;
      records.push({ id, shapeId, text: claimNode?.textContent.trim() ?? '', visible: visible(claimNode) });
      supports.push({
        id,
        shapeId,
        side: c?.side,
        questionId: c?.questionId,
        score,
        expected,
        votes: expectedVotes,
        total: supportCount,
        matched,
        visible: visible(tally),
      });
    }
    const supportsOK =
      claims.length === supports.length &&
      claims.every((c) => supports.some((e) => e.id === c.id && e.matched));
    const latest = records.find((c) => c.id === claims.at(-1)?.id);
    const mode = pieces.find((p) => p.mode === 'full')?.kind ?? 'live';
    const desk = {
      bounds: {
        desk: rect(stage),
        question: rect(q),
        argument: rect(faces.get(latest?.shapeId)),
        source: rect(sourceDetail),
        claim: rect(claimDetail),
        audience: rect(poll),
        diagram: rect(diagram),
        crop: rect(crop),
        snippet: rect(snippet),
        clock: rect(clock),
      },
      mode,
      pieces,
      supports,
      supportsOK,
      questions: questionsDOM.length,
      claims: records.length,
      visible: visible(stage),
      questionVisible: visible(q),
      questionText: q?.querySelector('q')?.textContent.trim(),
      questionId: q?.dataset.questionId,
      clock: { ...clock?.dataset, durationMs: clock?.dataset.duration, visible: visible(clock) },
      cards: sources.filter(visible).map((e) => e.querySelector('[data-source-index]')?.dataset.sourceIndex),
      diagram: visible(diagram),
      sourceDetail: visible(sourceDetail),
      sourceIndex: sourceDetail?.dataset.sourceIndex,
      crop: !!crop,
      snippet: !!snippet,
      claimDetail: visible(claimDetail),
    };
    const widgets = liveShapes.map((shape) => {
      const el = faces.get(shape.id),
        kind = key(shape);
      const widget = { id: shape.id, kind, visible: visible(el), mode: el?.dataset.mode, rect: rect(el) };
      if (kind === 'debate')
        Object.assign(widget, board?.dataset, {
          records: records.map((c) => c.text),
          recordIds: records.map((c) => c.id),
          visibleClaimIds: records.filter((c) => c.visible).map((c) => c.id),
          audience: { ...poll?.dataset, visible: visible(poll) },
        });
      if (kind === 'timer') Object.assign(widget, desk.clock);
      if (kind === 'poll') Object.assign(widget, poll?.dataset);
      if (kind === 'research')
        Object.assign(widget, diagram?.dataset, {
          phase: diagram ? 'ready' : 'pending',
          links,
          visible: visible(diagram),
        });
      if (kind === 'clippings') {
        const image = el?.querySelector('[data-testid=source-crop]');
        const txt = el?.querySelector('[data-testid=source-snippet]');
        Object.assign(widget, {
          sourceKind: el?.querySelector('[data-source-index]')?.dataset.kind,
          url: el?.querySelector('a[href^="https:"]')?.href,
          crop: !!(visible(image) && image.complete && image.naturalWidth),
          excerpt: !!(visible(txt) && txt.textContent.trim()),
        });
      }
      return widget;
    });
    return { desk, visible: desk.visible, widgets };
  };
  m.visual = () => {
    const orbit = document.querySelector('[data-orbit=stage]');
    if (orbit) return orbitView(orbit);
    const stage = document.querySelector('[data-testid=live-desk]');
    const indicator = stage?.querySelector('[data-testid=live-question]');
    const timer = stage?.querySelector('[data-testid=desk-clock]');
    const stageVisible = visible(stage);
    const sourceDetail = stage?.querySelector('[data-testid=source-detail]');
    const allClaims = (el) =>
      [...el.querySelectorAll('[data-claim-text],.ld-claim[data-id] q')].map((a) => ({
        id: a.dataset.claimText || a.closest('[data-id]')?.dataset.id,
        text: a.textContent.trim(),
        visible: visible(a),
      }));
    const rect = (el) => {
      if (!visible(el)) return null;
      const r = el.getBoundingClientRect();
      return [r.x, r.y, r.width, r.height].map(Math.round);
    };
    const desk = stage
      ? {
          bounds: {
            desk: rect(stage),
            question: rect(indicator),
            argument:
              rect(stage.querySelector('.ld-claim[aria-pressed=true]')) ??
              rect(stage.querySelector('.ld-claim')),
            source: rect(sourceDetail),
            claim: rect(stage.querySelector('[data-testid=claim-detail]')),
            audience: rect(stage.querySelector('[data-testid=debate-audience]')),
            diagram: rect(stage.querySelector('[data-testid=live-diagram]')),
            crop: rect((sourceDetail || stage).querySelector('[data-testid=source-crop]')),
            snippet: rect((sourceDetail || stage).querySelector('[data-testid=source-snippet]')),
            clock: rect(timer),
          },
          ...stage.dataset,
          visible: stageVisible,
          questionVisible: visible(indicator),
          questionText: indicator?.querySelector('q')?.textContent?.trim(),
          questionId: indicator?.dataset.questionId,
          clock: { visible: visible(timer), ...timer?.dataset },
          diagram: visible(stage.querySelector('[data-testid=live-diagram]')),
          cards: [...(sourceDetail || stage).querySelectorAll('[data-testid=source-card]')]
            .filter(visible)
            .map((e) => e.dataset.sourceIndex),
          sourceDetail: visible(sourceDetail),
          sourceIndex: sourceDetail?.dataset.sourceIndex,
          crop: [...(sourceDetail || stage).querySelectorAll('[data-testid=source-crop]')].some(
            (e) => visible(e) && (e.tagName !== 'IMG' || (e.complete && e.naturalWidth > 0)),
          ),
          snippet: [...(sourceDetail || stage).querySelectorAll('[data-testid=source-snippet]')].some(
            (e) => visible(e) && !!e.textContent.trim(),
          ),
          claimDetail: visible(stage.querySelector('[data-testid=claim-detail]')),
        }
      : null;
    const widgets = all().map((s) => {
      const kind = key(s),
        el = node(s);
      const detail = { ...el?.dataset, id: s.id, kind, visible: visible(el) };
      if (kind === 'poll' && el)
        detail.votes = [...el.querySelectorAll('[data-votes]')].map((e) => [
          e.dataset.optionIndex,
          +e.dataset.votes,
        ]);
      if (kind === 'debate' && el) {
        const pulse = node(s, '[data-testid="debate-audience"]');
        detail.audience = { visible: visible(pulse), ...pulse?.dataset };
        const records = allClaims(el);
        detail.records = records.map((e) => e.text);
        detail.recordIds = records.map((e) => e.id);
        detail.visibleClaimIds = records.filter((e) => e.visible).map((e) => e.id);
      }
      if (kind === 'clippings' && el) {
        detail.sourceKind = el.dataset.kind;
        const crop = el.querySelector('[data-testid=canvas-crop]');
        const snippet = el.querySelector('[data-testid=canvas-snippet]');
        detail.crop = !!(visible(crop) && crop.complete && crop.naturalWidth);
        detail.excerpt = !!(visible(snippet) && snippet.textContent.trim());
        detail.url = el.querySelector('footer a[href]')?.href;
        const b = el.getBoundingClientRect();
        detail.rect = [b.x, b.y, b.width, b.height].map(Math.round);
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
      desk,
      visible: stage
        ? stageVisible
        : ['timer', 'poll', 'debate'].every((k) => widgets.some((w) => w.kind === k && w.visible)),
      widgets,
    };
  };
  m.matched = (s, vs) => {
    if (!s.timer || !s.poll || !s.debate || !vs.visible) return false;
    const t = vs.widgets.find((w) => w.id === s.timer.id),
      p = vs.widgets.find((w) => w.id === s.poll.id),
      d = vs.widgets.find((w) => w.id === s.debate.id);
    const clock = vs.desk?.clock ?? t;
    if (
      !clock?.visible ||
      Number(clock.durationMs) !== s.timer.durationMs ||
      clock.running !== String(s.timer.endsAt != null && s.timer.endsAt > Date.now())
    )
      return false;
    if (
      !vs.desk &&
      (!p?.visible ||
        p.question !== s.poll.question ||
        p.closed !== String(s.poll.closed) ||
        Number(p.total) !== Object.keys(s.poll.votes).length ||
        p.votes.length !== s.poll.options.length ||
        p.votes.some(([i, n]) => s.poll.counts[+i] !== n))
    )
      return false;
    if (
      !d?.visible ||
      Number(d.forScore) !== s.debate.scores[0] ||
      Number(d.againstScore) !== s.debate.scores[1] ||
      Number(d.claims) !== s.debate.claims.length
    )
      return false;
    const compact = (x) => x.replace(/\s+/g, ' ').trim();
    if (
      !s.debate.claims.every((c) =>
        d.records.some((x, i) => d.recordIds[i] === c.id && compact(x) === compact(c.text)),
      )
    )
      return false;
    if (vs.desk && vs.desk.mode === 'live') {
      if (+vs.desk.questions !== s.debate.questions.length) return false;
      if (vs.desk.pieces) {
        if (!vs.desk.supportsOK || !p?.visible) return false;
        const newestQuestion = s.debate.questions.at(-1);
        if (
          newestQuestion &&
          (!vs.desk.questionVisible ||
            vs.desk.questionId !== newestQuestion.id ||
            compact(vs.desk.questionText || '') !== compact(newestQuestion.text))
        )
          return false;
      }
      const newest = s.debate.claims.at(-1);
      if (newest && !d.visibleClaimIds.includes(newest.id)) return false;
    }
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
        kind === 'all' ||
        (kind === 'reference-wall' && ['clippings', 'research'].includes(key(s))) ||
        (kind === 'main' ? ['timer', 'poll', 'debate'].includes(key(s)) : key(s) === kind),
    );
    const boxes = objs.map((s) => ed.getShapePageBounds(s.id)).filter(Boolean);
    if (!boxes.length) return false;
    const x = Math.min(...boxes.map((b) => b.x)),
      y = Math.min(...boxes.map((b) => b.y));
    const w = Math.max(...boxes.map((b) => b.x + b.w)) - x,
      h = Math.max(...boxes.map((b) => b.y + b.h)) - y;
    const z = Math.min(1.16, (innerWidth - 102) / w, (innerHeight - 260) / h);
    ed.setCamera(
      { x: innerWidth / 2 / z - x - w / 2, y: (innerHeight / 2 - 54) / z - y - h / 2, z },
      transition ? { animation: { duration: transition } } : {},
    );
    m.events.push({ what: 'camera', kind, at: stamp() });
    return true;
  };
  m.arrange = () => {
    // Initial synthetic operator action only: dimensions and layout of UI-created shapes.
    const places = [
      [get('timer'), 1610, 0, 760, 368],
      [get('poll'), 1610, 398, 760, 482],
      [get('debate'), 0, 0, 1350, 880],
    ];
    ed.updateShapes(places.map(([s, x, y, w, h]) => ({ id: s.id, type: s.type, x, y, props: { w, h } })));
    ed.selectNone();
    m.center();
  };
  const note = (what, state, extra) => m.events.push({ at: stamp(), what, state, ...extra });
  let signature = '';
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
      requestAnimationFrame(() => {
        if (sig !== signature) return;
        const next = m.visual();
        note(m.matched(state, next) ? 'frame' : 'unverified-frame', state, { visual: next });
      });
    }
    requestAnimationFrame(sample);
  };
  // Media decodes can finish between room changes; capture the first real,
  // visible appearance of each exhibit without logging the actual image bytes.
  const exhibits = new Set();
  const recordMedia = () => {
    const orbit = document.querySelector('[data-orbit=stage]');
    const desk = orbit
      ? document.querySelector('.native-canvas')
      : document.querySelector('[data-testid=live-desk]');
    if (!desk || !visible(desk)) return;
    for (const tag of ['live-diagram', 'source-snippet', 'source-crop']) {
      for (const el of desk.querySelectorAll('[data-testid=' + tag + ']')) {
        const idx = el.closest('[data-source-index]')?.dataset.sourceIndex;
        const expanded = !!el.closest('[data-testid=source-detail]');
        const k = tag + '-' + idx + '-' + expanded;
        if (exhibits.has(k) || !visible(el)) continue;
        if (tag === 'source-crop' && (!el.complete || !el.naturalWidth)) continue;
        if (tag === 'source-snippet' && !el.textContent.trim()) continue;
        exhibits.add(k);
        requestAnimationFrame(() =>
          requestAnimationFrame(() => {
            if (!el.isConnected || !visible(el)) {
              exhibits.delete(k);
              return;
            }
            m.events.push({
              what: 'desk-media',
              at: stamp(),
              tag,
              index: idx,
              expanded,
              mode: el.closest('[data-orbit]')?.dataset.mode ?? desk.dataset.mode,
              width: el.naturalWidth,
              height: el.naturalHeight,
            });
          }),
        );
      }
    }
  };
  const recorder = new MutationObserver(() => recordMedia());
  recorder.observe(document.querySelector('.native-canvas'), { childList: true, subtree: true });
  document.addEventListener(
    'load',
    (e) => {
      if (e.target?.dataset?.testid === 'source-crop') recordMedia();
    },
    true,
  );
  ed.store.listen(watch, { scope: 'document' });
  watch();
}
