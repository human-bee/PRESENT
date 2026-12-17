# Evidence during a live discussion

This study uses the C hearing, shared timer and a custom three-option ballot in a fresh InvisibleOS room. The visual briefing runs inside the activity engine. The test code handles speech, UI actions, audience ballots, camera positioning and observation. No source URLs, research queries, model responses or canvas claims enter the engine through the benchmark.

The two guest voices are synthetic. The script condenses an interview on [POLITICO’s The Conversation, November 25, 2026](https://www.youtube.com/watch?v=AvugByrSnNw). The src values mark approximate starting seconds in its English automatic captions. Host questions illustrate potential objections, not a claim about the interviewer’s position. The producer adds room commands and a comparison of the New York and California provisions. The simulated audience is scripted and its preferences are never judge points.

## Run

Use Node 24 and npm ci at the repo root. Use a fresh loopback server on port 4375 with a separate PRESENT_ENV_FILE, PRESENT_DATA_DIRECTORY and no production integrations. Build via npm run build -- --mode benchmark to enable the observation handle. For a provider-free rehearsal run node driver.mjs rehearsal from this directory. The two browser clients must see the same room. The operator links a simulated poll on the active debate and opts into Follow the conversation and Bring in sources automatically with a shared microphone.

For a separately authorized live run, supply OPENAI_API_KEY only to the isolated server. Restrict its paid provider budget. The driver has a durable two-session ceiling for interrupted attempts. Prepare matching plain UTF-8 text and mono 24 kHz PCM WAV for each synthetic line, numbered from one under audio/policy-1.txt and audio/policy-1.wav. The recorded trial used gpt-4o-mini-tts with coral for producer, marin for host and cedar for guest. From this directory, run PRESENT_LIVE_ROOMOS=1 node driver.mjs live. Keep keys, recordings, session budgets and raw event logs out of Git. To render the recorded test on macOS or Linux with Pillow, ffmpeg and ffprobe installed, use python3 render.py runs/live.

## Evaluation

A pass requires the expected effect, matching native state on both browsers and visible UI indicators on consecutive animation frames. A claim must be grounded in its own captured utterance, have the expected stance and match the topic. An unasserted question must cause no edits. Matching stored content alone is insufficient. Times are relative to the last audible input sample and may be negative for streaming actions. The observer scrolls to new arguments. The original trial lost visibility of the audience after scrolling to the tenth argument, even though every state mutation and the export were correct. The follow-up pinned that section, adjusted percentage precision, added a linked claim index and qualified dated comparisons. Report first-run and follow-up results separately.
