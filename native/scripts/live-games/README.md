# Empty-room game trials

These are three experiments in E's native PRESENT room. The recorder and the evaluator can see the scripted speakers. The live agent receives microphone audio and the current room, with no access to future dialogue, expected turns or grading. One shared synthetic microphone plays one line at a time. Three distinct Chromium contexts share the native document. Personal microphones, speaker identification, simultaneous voices, physical iPad audio and unscripted people require separate trials.

## Reproduce a run

1. Use Node 24, install the repository dependencies, and install the Playwright Chromium browser. Use a scratch checkout. The command builds the benchmark client with editor inspection enabled and binds the server to loopback.
2. Record your own speech or synthesize one mono PCM16 24 kHz WAV per spoken line from `bench/stories.json`. Put it in `bench/audio/<game>-<one-based-turn>.wav` with a matching UTF-8 `.txt`. For the die branch provide high-1, low-1 and fallback-1 in the same format instead of ocean-6. The original run used gpt-4o-mini-tts with Marin, Ash and Cedar for Mia, Jules and Theo.
3. Provide OPENAI_API_KEY outside the checkout. Running `PRESENT_LIVE_ROOMOS=1 bash scripts/live-games/run.sh` from the repository root spends API credits. The server reserves attempts durably, with caps of five live sessions, 72 planner requests and five image requests. Never share the raw data folder. The recorder refuses a previously reserved game.
4. To generate the mobile report, make ffmpeg, ffprobe, Python 3 with Pillow and Node with sharp available. For a separate sharp install set PRESENT_RENDER_ASSETS to its package directory. Run `zsh scripts/live-games/encode.sh` from the repository root. Open the resulting `public/index.html`. Keep the media beside the HTML.

The action log uses final speech, provider start/end, native change, rendered frames and peer agreement. Latencies use the last non-silent input sample as zero. A correct refusal to move can earn a pass with no frame timing. Manual actions are measured separately. Generated art is requested once after the first board appears and can finish while play continues. All three videos run at original speed. Terminal results, missed turns, planner tokens and the first empty-state checks are available in the report.

## Playing with friends

For development, enable PRESENT_LISTEN_AND_BUILD and PRESENT_GAME_ART with value 1 on a trusted isolated local server using PRESENT_ACCESS_MODE=local. Use VITE_PRESENT_GAME_LAB=1 in development for touch-first voice setup. Choose one shared microphone when in the same space. Obtain everyone's agreement before starting. Speech is sent for processing, and participants can read the transcript. Use separate rooms for separate games. This profile processes speech silently. It does not host a video call. Keep the local server private.
