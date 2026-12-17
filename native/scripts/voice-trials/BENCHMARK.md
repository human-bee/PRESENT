# PRESENT widget comparison protocol

One run covers one timer, poll or debate in one edition. It starts an empty random local room with Morgan in a recorded Chromium context and Riley in a second context. Both clients mount the real InvisibleOS canvas and use the production controls. The camera is centered by the fixture. No widget data, captions, requests, model responses or tool decisions are injected.

## Before running

Use the same Node 24, Chromium build, server configuration, machine and audio files throughout. Install the workspace dependencies with `npm ci`. Build the target with `node scripts/sync-assets.mjs` and `node_modules/.bin/vite build --mode benchmark` to expose the read-only observations through the app’s test editor handle. Use a disposable data directory, separate environment file, loopback address and distinct port for each server. Keep provider calls disabled during setup. Set `PRESENT_BENCH_WORKSPACE` to the target checkout to use another checkout.

```sh
node --test grade.test.mjs
node driver.mjs a timer 4371 smoke
```

The provider-free smoke performs UI setup and the human action, checks both views and reloads Riley. Set `PRESENT_BENCH_SMOKE_RECORD=1` for an offline recording. For live evaluation, enable only the approved provider and session budget in the isolated server. Supply one mono PCM WAV and matching UTF-8 text for every line of `script.json` in `audio/<tool>-<line>.wav` and `audio/<tool>-<line>.txt`, indexed from 1. Reuse the identical samples in A, B and C. The driver records input hashes and blocks voice session requests without explicit live opt-in.

```sh
PRESENT_LIVE_ROOMOS=1 node driver.mjs a timer 4371 suite
```

Use a unique run label and one invocation per edition and tool. The driver reserves at most 12 synthetic sessions across the suite, one per run. Preserve the session ledger and all failures. Do not commit recordings, provider traces or credentials.

## What gets tested

Riley configures the agenda, votes for a bicycle bridge, or gives Against a point. Morgan uses one continuous personal microphone session per tool. The two browser participants share the native canvas. They do not join a video call. Morgan’s inputs are synthetic speech played through the browser microphone fixture, never substituted as text. The gateway chooses whether and how to act. Spoken playback is off on turns 1–4, on for 5–7 and off again for 8–9. The benchmark does not measure a physical speaker, room acoustics, overlapping speech or multi-speaker diarization. For Debate, automatic research and ambient claim extraction are turned off to isolate explicit requests from unsolicited edits.

Each script extends from a short command through contextual and indirect follow-ups to a negative control on turn 8, then a longer instruction on turn 9. The scripts test one fixed sequence per widget and cannot establish maximum supported conversation length. Branch differences share the same gateway and audio. Repeat runs are necessary to attribute small timing differences to the designs.

## Evidence and scoring

- `result.json` contains setup, human action, initial and final state on both clients, nine steps, peer reload and voice metadata. `events.jsonl` appends the same completed steps. `trace.json` contains the timestamped observer streams for Morgan and Riley in order. `raw.webm` records the browser window. If enabled speech was received, `agent.jsonl` stores time-stamped PCM blocks to mix with the original WAVs in postproduction.
- A step passes when the intended change occurred exactly once on the original target, no extra shape appeared, the target state matches across clients, and both clients observed matching rendered widget data after consecutive animation frames. The timer checks the expected agenda and duration changes. The poll checks Riley's retained ballot, counts and options. Debate checks side, claim identity, version, review state or score. See `grade.mjs` for exact comparisons. The UI check combines the rendered control attributes and the native record. It does not perform pixel OCR of every word.
- A negative control requires received input caption fragments and no target or shape-count change on either client over a 7.2-second post-speech observation window. Other turns allow up to 11.2 seconds, or 14 seconds on the final long turn. A completed action can proceed after 2.1 seconds if the channel is idle for at least 1.35 seconds and the spoken response policy allows it. The end-of-turn observation window is separate from measured latency.
- All absolute times use Unix epoch milliseconds from the same machine. The `ms` fields are milliseconds relative to the final non-silent input sample observed at the microphone fixture. Streaming checkpoints can precede that instant. `firstCaption` and `lastCaption` are received transcript deltas, `delegate` is the first delegation event, `model` the first completed model tool call, `dispatch` the first tool HTTP request, `http` its received HTTP headers, `returned` the first outgoing function result, `store` the first matching native record, and `frame` and `peerFrame` the matching rendered UI observations. These are browser-side proxies, not independent provider internals. On multi-call turns the first dispatch can be a lookup. A missing checkpoint stays null. Do not treat a miss or a no-op as instantaneous.
- `ms.audio` marks the first energetic inbound PCM block while browser playback was enabled. The test browser uses muted system output. A generated response may still be present while PRESENT suppresses playback. A spoken reply alone never proves a successful action.
- For delegated model usage, sum unique completed response IDs from Morgan’s trace and report input, cached input and output separately. Cached input is part of the input count. Voice session usage updates may contain cumulative audio seconds only, so use the maximum observed seconds and label them separately. Do not treat absent voice tokens as zero or add cumulative updates. Include server-side calls separately when applicable. The driver never estimates billing.

## Paired-room challenge

Run from this folder with the same port and edition as the other checks. Run the commands without PRESENT_LIVE_ROOMOS first to verify the UI without paying for a voice session. The mixed run starts two different timers, one poll and one debate. It checks for three audible requests to clarify, three corrected actions and one compound action. Inspect the recorded replies alongside the heuristic for questions. Playback is enabled throughout this challenge.

```sh
node challenge.mjs c mixed 4373 smoke
```

For the authorized live tests we used the Marin synthetic voice, mono WAV at 24 kHz and the gpt-4o-mini-tts model. Supply matched audio and text clips for both scripts using the audio naming convention above. Check the script text and hashes before comparing runs. The initial runs shared one session ledger for all three branches. Use the same driver directory across ports to preserve that limit. Use a unique label for new work.

For a run labelled suite, render with Python 3, Pillow, ffmpeg and ffprobe. The renderer mixes the exact played clips and any received reply audio under the unmodified browser capture. The grade is independent of the added timing strip. score.mjs reads all rendered suite runs in this directory and writes aggregate JSON and a CSV in report/. It contains the design review for these specific builds.

```sh
python3 render.py runs/suite-c-timer
node score.mjs
```

Do not check test rooms, generated recordings, authorization details or voice traces into Git.
