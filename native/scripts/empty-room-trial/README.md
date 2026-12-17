# E · Empty room trials

The two filmed runs start from a blank, newly created room in local mode at revision e32f3bc. The voice session receives a request to transcribe only. When a user caption is saved, the local listener passes the new caption, at most four previous user captions and the current assembly shapes to the same Sol planner. The planner can choose a standup, a crawl or no scene. The app has a fixed component library, original illustrative assets and a layout algorithm for each kind of scene. There are no preselected actors, issues, tasks, quests or maps in the room.

## Try a session

Use Node 24 and the setup in the repository README. Set PRESENT_ACCESS_MODE=local and PRESENT_LISTEN_AND_BUILD=1 on a separate local server with a disposable data directory. The opt-in replaces ordinary voice delegation with a quiet caption listener and model-backed planning. It requires the server's approved API key. It does not apply to hosted invitation mode. Open a fresh room and select a microphone. Start talking about a team check-in or a tabletop adventure. Connect a Linear workspace for the room before requesting a read-only issue lookup. The app sends current assembly state and recent captions for processing. Only use it with participants who have agreed to that.

Drag a card by its handle. Open an arrow to inspect the card, follow its links or return to the group. Gather rearranges the cards. The health, item, task and dice controls change native records. The die uses browser randomness. It is a casual shared game, not an authoritative game server.

## Replay and inspect

The recorder is separate from the app. Its only story input to the room is one clip at a time via a synthetic microphone. Two Chromium contexts share the native editor. The recorded input is paced. Speech comes from multiple fictional roles on one track. The second browser interacts with the app. The spoken branch after the roll uses a different prerecorded clip for a result of 11 or higher.

The local evidence archive includes the exact input WAVs. For a replay place them in audio next to the script, with associated txt files. Build the app using Vite in benchmark mode. Use an isolated local server on port 4385 with a bounded live-session and model-call budget. For each scene place a fresh random room ID in PRESENT_BENCH_DATA/<scene>.txt. Connect the intended read-only Linear account only in the standup room. Subscribe the server to the present.assembly diagnostics channel and append each event as JSON to PRESENT_BENCH_DATA/room/events.jsonl. Keep its private storage and credentials outside the repository. The recorder reserves one session per scene on disk.

Run the following from this folder only when authorized for real provider usage.

```sh
PRESENT_LIVE_ROOMOS=1 node driver.mjs standup
PRESENT_LIVE_ROOMOS=1 node driver.mjs crawl
python3 render.py runs/standup runs/crawl
```

The normal-speed films preserve setup and pauses. The lower caption strip and audio are synchronized to measured input times. No agent replies are included. Both display checks use real document records, viewport bounds and two animation frames. The grader uses expected semantic transitions and names. A passing result does not assert that every visual detail is correct.

After the recorded test, the operator's task selector was restricted to the intended owner. In the recorded build the broad selector checked off the tester’s task prematurely. The planner guidance was also revised to distinguish concerns from blockers and shipment from verification. These changes have not been scored in a second live run.
