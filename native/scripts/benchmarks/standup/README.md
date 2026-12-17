# Four-person standup

This script uses the committed revision plus isolated clock probes. Run from a Node 24 checkout after `npm ci`. Install Playwright Chromium. The speech fixture uses macOS `say`, Python 3, ffmpeg and ffprobe. The default invocation builds only.

```sh
node scripts/benchmarks/standup/run.mjs
```

Live mode takes 20 minutes plus setup and encoding. It uses four independent Chromium contexts, a LiveKit audio call, 12 addressed voice requests and a maximum of 14 GPT-Live connections including retries. It consumes API and LiveKit usage. A read-only Linear lookup shares up to eight results in the isolated room and these may appear on the recording. There are no Linear writes. Use a connected test workspace and keep the output private.

Supply OPENAI_API_KEY, LIVEKIT_URL, LIVEKIT_API_KEY and LIVEKIT_API_SECRET through the server environment. Set PRESENT_STANDUP_LINEAR_WORKSPACE to an exact connected workspace name. Codex must be installed and signed in. For longer retention choose an existing private directory for PRESENT_BENCH_ROOT. With explicit authorization for a new live run, invoke the following command.

```sh
PRESENT_LIVE_ROOMOS=1 node scripts/benchmarks/standup/run.mjs --live
```

The runner prints a new private folder. It holds raw browser and server traces, synthetic audio, the room and a report folder. Keep all raw material outside Git. The report includes step and call CSVs, JSON, video and subtitles. The presentation page for the December 11 run is a separate artifact. Timings use a single machine's clock. Speech end uses an AudioWorklet. A change must reach the store and mount in the DOM, followed by two animation frames. Iframe updates wait for expected values. These are client observations. Provider-side work and glass-to-glass latency require separate instrumentation.

The spoken prompts are independent personal listeners. The standup's automatic ambient extraction is off. This tests directed changes while peers edit other widgets. Validate content and geometry separately from delivery. A recorded action can synchronize the wrong words.
