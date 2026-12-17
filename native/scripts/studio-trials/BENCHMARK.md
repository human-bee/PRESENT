# PRESENT live desk comparison

Each edition uses the same 14 synthetic microphone clips and the same three waves of audience votes. The operator opens the real room controls and chooses views. PRESENT decides whether to extract arguments and questions, start research, retrieve sources, and generate the comparison and clippings. The test supplies no citations, summaries, model answers or question records.

## Run without providers

Use Node 24, npm ci and the Playwright Chromium browser. Build each checkout in benchmark mode, which exposes the editor for state observations and positioning. Start a fresh, isolated loopback host for each edition. Use distinct ports and disposable data directories. For example, from the root of the C checkout, with provider credentials unset, use

```sh
npm ci
node scripts/sync-assets.mjs
node_modules/.bin/vite build --mode benchmark
trial_dir=$(mktemp -d)
touch "$trial_dir/test.env"
PRESENT_ENV_FILE="$trial_dir/test.env" PRESENT_DATA_DIRECTORY="$trial_dir/room" \
  PRESENT_HOST=127.0.0.1 PRESENT_ACCESS_MODE=local PRESENT_PORT=4383 \
  NODE_ENV=production node --import tsx server/index.ts
```

Use ports 4381 for A, 4382 for B and 4383 for C. From one copy of this directory, run

```sh
node --test grade.test.mjs observe.test.mjs
node driver.mjs c rehearsal
./suite.sh a b c
```

The suite runs the editions sequentially. It uses the fixed port mapping and defaults to a timestamped, provider-free rehearsal. A single driver invocation accepts a custom PRESENT_PORT and a unique run label. The driver reads dependencies and the microphone fixture from its own checkout unless PRESENT_BENCH_WORKSPACE is set. Keep one shared driver directory and the same script and audio for all measurements. Remove any inherited PRESENT_LIVE_ROOMOS setting for a rehearsal. The dry run checks room setup, the live desk, a peer vote, all vote waves, scorecard export and reload. It cannot verify live argument extraction, research or reference images.

## Matched voice inputs

The source is [POLITICO’s November 25, 2026 interview with Alex Bores](https://www.youtube.com/watch?v=AvugByrSnNw). In script.json the src values are approximate seconds into the source. The English automatic captions were condensed for synthetic host and guest voices. A producer adds the legislative comparison and four controls. The test labels indicate scripted roles. The shared mic leaves speaker identity unknown.

For a live run, provide the original fixture audio as audio/policy-1.wav through audio/policy-14.wav, each with a matching UTF-8 .txt file. Recordings are excluded from the repository. Use mono 24 kHz PCM16 WAV. The driver checks text against the script, verifies the file header and saves a SHA-256 hash per turn. Use the hashes to verify input parity across editions. A browser clock tracks non-silent samples. One continuous, quiet-mode voice session receives the speech in real time, with pauses for replies and inspection. This measures a paced replay, not an overlapping multi-speaker call.

## Live invocation

Use only with explicit authorization for billable calls. Provide the OpenAI key only to the server through its private environment. Use a durable server-side request budget as well. The captured configuration used GPT-Live 1.1, Sol 6.2 and Ultrafast voice delegation. For the clipping path enable PRESENT_SOURCE_CLIPS=1 on the server. The optional local Firecrawl connector uses PRESENT_FIRECRAWL_APP=1 and an already authorized Codex app account. PDF excerpts use Python with pypdfium2, optionally selected via PRESENT_CLIP_PYTHON.

```sh
PRESENT_LIVE_ROOMOS=1 ./suite.sh a b c
```

There is one durable live session reservation per edition in session-budget. Changing the run label does not reset it. A failed attempt retains its reservation. A STOP file stops the suite before the next edition. The driver never starts a server. Save failures as well as successes. Do not commit traces, recordings, provider logs, credentials or local room data.

## What is tested

- Two browser contexts share a native tldraw room. The operator arranges the three UI-created objects, links the poll, opts into ambient listening and automatic sources, and enters Live desk. A peer retains the native controls. The recorded operator switches back briefly to the native views, checks sources, and attempts to inspect a claim and its question. Camera movement and UI clicks are distinct from model actions.
- The first simulated voter uses the poll UI. The remaining seven send actual ballot operations as separate simulated participants. The three scripted waves after turns 3, 8 and 12 yield counts of 1/1/2, 3/2/2 and 5/2/1 in ballot order. Each wave checks both clients and unchanged judge scores.
- A claim needs an exact supporting excerpt in the current saved shared-microphone caption, an unknown speaker, and the expected stance and topic. Implications, evidence needs, reasoning tags and reply links are tracked separately. A paraphrase can miss a text check. Inspect the result of the turn before diagnosing a failure.
- The pure host question on turn 9 must appear as a separate caption-backed question in the live view. It must not change claims, timers, ballots or scores. The earlier no-mutation check is also recorded as legacyHold.
- During live turns the operator’s timer and audience strip, full list of claim records, visible newest claim and linked peer controls must agree with native state. DOM visibility and consecutive animation frames approximate display timing. The method does not use pixel OCR or require every item in a scrollable history to fit simultaneously.
- Each turn waits up to 14 seconds after the last audible input sample. Research runs independently. The full source check requires at least two primary references, two news links and two comparisons, linked to a saved claim, with matching source links in both browsers. Excerpts, successfully decoded crops and the effectiveness of expansion controls are evaluated separately.

## Reading the evidence

The run folder under runs/ contains result.json, events.jsonl, trace.json, the exported scorecard, screenshots and a raw WebM for recorded runs. The suite-level console log lives beside the script. Times in each turn’s ms fields are offsets from the end of speech. A negative offset means an event occurred during the utterance. Absolute scene timestamps are epoch milliseconds. Missing values are not zeros.

Use research.marks for diagram and media timing, deskChecks and scenes for disclosure and source detail, and clippings and clippingViews for visible native cards. The native clipping widget is identified as kind "clippings". Its separate sourceKind describes primary or news material. The observer reduces repeated inline image bytes to a length and a compact checksum. Read the frame and the original source before treating a clipping as proof. Keep server-side search and extraction usage separate from the voice channel’s delegated model usage.

## Playback and comparison

Use Python 3 with Pillow, ffmpeg and ffprobe. Set PRESENT_BENCH_WORKSPACE to your checkout if the fonts are stored elsewhere. After the three live recordings, pass the actual run directories in A, B, C order.

```sh
python3 render.py runs/live-a runs/live-b runs/live-c
python3 render.py --compare runs/live-a runs/live-b runs/live-c
```

The comparison uses the common input audio and real video crops. It aligns the end of speech for each selected turn, and separately aligns inspection scenes by their event timestamps. A fallback locates clipping rectangles in the matching still when reading an older report with missing native geometry. Each full recording keeps pauses and shows measured timings in a lower strip.
## Watch a debate on the canvas

Start a Debate in Activities. Choose **Live desk** on the embedded debate. Live follows the latest question, shows both arguments alongside the comparison and keeps the timer and ballot visible. Select Arguments or a question to filter the conversation, open a claim to inspect the original words and analysis, or choose Sources to examine a clipping. Use **The floor** to return to the full editor. This is a local view, so another participant can keep editing.

Link the audience poll on the floor, use one visible room timer and enable both conversation following and automatic research. With a working voice configuration, a public comparison can trigger the research brief. A single comparison is produced per debate epoch. Other claims record a suggested evidence check, which does not verify the claim. Each successful source capture creates a movable widget below the brief. Turning off automatic research stops future publication.

To enable server-side clipping set PRESENT_SOURCE_CLIPS=1. The local Codex Firecrawl integration uses PRESENT_ACCESS_MODE=local, PRESENT_FIRECRAWL_APP=1 and an enabled Firecrawl account. Select a different account with PRESENT_FIRECRAWL_ACCOUNT. Install the Playwright Chromium runtime for screenshots. The HTML and PDF excerpt fallback does not require Firecrawl. Public search requests and scraping send the subject of the comparison or public URLs to their providers. No actor credentials are embedded in the canvas.

The captured revisions are abc4065 (A), 0f87124 (B) and 535171d (C). They used the same 14 clips, one continuous shared microphone per room, synthetic ballots and an operator for view changes. Post-trial fixes preserve the full preview aspect ratio, reflow a highlighted passage for legibility and distinguish native cards from source categories in the observer. These changes are excluded from the original scores.
