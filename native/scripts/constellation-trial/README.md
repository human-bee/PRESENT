# D · Constellation

Create a timer and a poll. In a Debate activity, choose Audience poll, check the binding, and choose Constellation. The compact cards are separate present-widget shapes. Drag a title, focus any card with its arrow and return with Back. The full motion contains the original floor and scorecard. Gather resets the family arrangement. The first two ballot choices initially map to the first two sides. Expand the poll and change those assignments if necessary. Extra choices such as undecided remain in the denominator. Side support never changes verification or judge points.

Turn on Follow the conversation and Bring in sources automatically to populate the room by voice. Claim and question shapes are references to RoomOS. The native activity store creates them in the same transaction as the extracted argument or host question. Geometry, focus, motion and ballot binding are shared. Cameras are per viewer. A drag or resize is preserved across focus changes. The app uses the original timer and poll IDs. Source cards and the comparative graphic link to a single research brief.

## Reproduce the trial

Follow the [voice trial prerequisites](../studio-trials/BENCHMARK.md) for a Node 24 checkout built with Vite in benchmark mode, the exact same audio directory, enabled providers, explicit budgets and disposable data. Use an isolated loopback server at port 4384. From this directory use the following commands.

```sh
node driver.mjs d dry1
# In an authorized, isolated live environment only
PRESENT_LIVE_ROOMOS=1 node driver.mjs d live
python3 render.py runs/live-d
python3 render.py --compare ../studio-trials/runs/live-a ../studio-trials/runs/live-b ../studio-trials/runs/live-c runs/live-d
```

Run labels are unique. A live browser consumes one durable session reservation. The server also needs its own spending limit. Do not commit private room data, credentials or recordings. Frame timing includes the real room UI and two browser contexts. The last vote timing uses the last ballot request and the slower matching browser frame. Local early actions can precede the end of speech.

The recorded application snapshot is 077cc23. Results include an independent research-coverage miss. Both primary records were on the canvas, and two other cited articles were omitted during synthesis. The later unreviewed-links fallback, camera adjustment and poll rebinding guard are separate from this recording.
