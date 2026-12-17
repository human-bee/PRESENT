# PRESENT

A room for people, their agents, and whatever they make together.

This native application includes RoomOS activities and a signed invitation profile. The canvas uses real tldraw: human drawing, shared instruments, generated applets and agent changes live in the same native document. The October release candidate consolidates PR #191 and the later Mini voice, placement and work-continuation fixes. See the [release manifest](docs/releases/p0-2026-10-12.md), [hosted readiness and required configuration](docs/cloud-readiness.md) and [earlier baseline measurements](docs/QA-2026-09-28.md).

## Widget study C

The Timer hourglass has a vertical duration control and a separate handoff. Debate puts corrections and disputes in the hearing record. Poll lets people place a vote on the crossing map and confirm before sharing.

Use **+ → A moment → Edit agenda**, **+ → A question → Edit poll → River crossing**, or **+ → Debate**. For the crossing scenario, set the debate topic to “How should we cross the river?” in Adapt activity. Travel times are examples until edited. Other topics use the same claim, evidence and score controls. Choose a local audio file to revisit a claim. The file and cue marks stay in this view and disappear on reload.

Voice updates share the native records with manual controls. A personal microphone is required to vote by voice. Select a target when several tools match. See the [voice comparison protocol](scripts/voice-trials/BENCHMARK.md) for the two-browser setup and the mixed-room challenge.

## Run

Requires Node 24+ and an installed, signed-in Codex CLI for subscription-backed model work.

```sh
npm ci
# For a new checkout only; preserve any existing operator environment.
cp -n .env.example .env.local
npm run dev
```

Open **http://127.0.0.1:4317**. The root creates a room; its link returns to that room. Entry starts no microphone, camera or model session. `PRESENT_PORT` selects another port. `PRESENT_ENV_FILE=/absolute/path/to/.env.local npm run dev` reuses an environment file without copying credentials. `npm run build && npm start` serves a local production bundle.

## Room settings and saved versions

Every room opens on one shared canvas with the native tldraw toolbar. Existing links to either view or the side-by-side comparison open the original document and keep the selected shape link. Use **Room settings** on the bottom dock, or **More room controls → Room settings** on smaller screens. Choose a personal **Video layout** there. The local preview also offers **Version history** and **Previous rooms**. To try an idea on independent data, choose **Version history → Save version → Restore as copy**.

Older Classic documents can be imported into new pages from **Room settings → Import a canvas**. The importer accepts native files and schema-bearing JSON document stores. V0 registers Classic custom widgets, toolbox, infographic and Mermaid shapes alongside native PRESENT widgets. Timer, document and diagram edits work in place. Some widgets offer a working copy, a draft for review or a shortcut to a current tool. The archive stays on the canvas. Importing a file does not start a job or reconnect a historical participant. External assets need embedded bytes or a matching local asset. Use a saved version for complete meeting history.

## Make room

Open **+ → Classic library** on a local preview to search the 25 Classic entries
by name, category or purpose. The same catalog feeds the single voice tool. Ask
to open the Image Generator for a panel, or ask for an image to place it directly.
Manual device consent and external approvals still apply. A fresh Linear lookup
is private until you share it. Refreshing an existing board asks for a lookup and
an explicit replacement of that board's shared results.

The image and infographic studios save short draft histories and support explicit
placement. Set only the server-side provider credentials in the private environment.
OpenAI uses `OPENAI_API_KEY`, Google uses `GEMINI_API_KEY` or `GOOGLE_API_KEY`,
Grok uses `XAI_API_KEY` and FLUX uses `FAL_API_KEY`. A configured credential
enables the corresponding choices. The account can still limit model availability.
Writing tools preview a summary or revision before anyone applies it.

Use the [four-person standup benchmark](scripts/benchmarks/standup/README.md)
to check the same collaboration path across builds. The default run only stages
and builds an isolated copy. The live run requires explicit opt-in.

- **Start an activity.** Choose **Activities** for Debate, Standup, Live room, Planning or Retrospective. Setup creates a native stage immediately, without a model turn. Debate opens directly on the canvas. The other activities can also open in a focused room view.
- **Follow the conversation.** Each participant can use a personal voice listener; shared microphones stay explicitly unattributed. Bounded context distinguishes preferences, claims, questions and corrections. Subject comparisons automatically bring sourced images onto the main floor. Numerical questions retrieve original source pages and produce a chart only when the exact numbers, units and comparison scope are supported. Quotes and source links stay attached.
- **Unblock a standup.** Newcomer introductions combine person-supplied strengths, read-only Linear team/project context and links to owned agent work. Prepare exact dependent work and let its owner authorize automatic start. Normal spoken completion is interpreted against the current blockers, independently checked, and gated by signed capture provenance and authorization. Ambiguous or retracted statements stay reviewable; no magic phrase or focus selection is required.
- **Bring in an audience.** A Live room has a separate audience link, incoming comments, host moderation, votes, and an on-air/next-up queue. YouTube chat is a read-only connector requiring `YOUTUBE_API_KEY` and an active chat ID. Local moderation does not moderate the external YouTube channel.

- **Draw directly.** Use tldraw’s bottom toolbar and style panel. Right-click a drawing tool on desktop to open a movable style palette. Native handles move, resize and rotate objects. Use **Fit everything** to frame the room. **F** selects the frame tool.
- **Ask in the composer.** Sol is the local default. The Codex catalog supplies the newest available Sol and Astra versions, with Luna 6 for bounded tasks. Composer speed shows Fast or Ultrafast when the selected model supports it. Existing Fast preferences carry over. Invite sessions default to the hosted Cerebras provider. Requests can draw native shapes, create or change a shared applet, research with source links, generate an image, or start a work card. Selection and viewport provide context. Choose another available model in settings. Requested models do not silently fall back; saved work keeps its exact executor model.
- **Add an instrument.** The plus opens notes, timers, dice, polls, documents, briefs, task boards, debate tools, cards, audience questions, captions and media. New instruments and opened rooms fit above the conversation controls. Generated HTML applets can implement additional shared interactions.
- **Request a feature.** Open **+ → Request a feature** to review the shared canvas card. Drafts, submission status and retest results are visible in the room. Only the originating browser can send or retry its drafts. Filing requires a Send action or an explicit voice request. A failed send leaves the text available to copy. Each submission includes a session ID. Room links remain optional. “Only show it on the canvas” still creates a separate native text box.
- **Edit several objects.** Select the prompts and say “Align these three prompts on the left and space them evenly.” PRESENT checks the selection count, places the left edges on one line and uses equal vertical gaps. “Make them smaller” and “Make them green” also work.
- **Undo that.** In the same tab, ask PRESENT to undo its latest canvas edit. It only restores the fields it changed. A conflicting change, a new connection to a created object, or a missing target stops the entire reversal. This leaves submitted requests alone.
- **Report what just happened.** Review the last voice action, targets, observed changes, errors and available screenshot locally. The latest result survives refresh in the same room and tab. Nothing is submitted. To file it explicitly, say **File a bug about what just happened**. Say **Show me what’s ready to retest** to check submitted tasks and reopen their evidence in this room.
- **Debug a report.** During intake the linked Codex thread can call `inspect_present_session` with the supplied session ID. The Mini operator can run `node --import tsx scripts/present-debug.ts watch SESSION` from the preview checkout with the server’s `PRESENT_DATA_DIRECTORY`. Use `inspect` for a snapshot. After checking a fix, finish a later Codex turn in the linked thread with `PRESENT_RETEST_READY REQUEST_ID fix summary` on its own last line, or use `node --import tsx scripts/present-debug.ts ready SESSION REQUEST_ID THREAD_ID "fix summary"`.
- **Meet.** Turn on mic, camera or screen sharing explicitly. LiveKit carries the human call; tiles can be placed on the canvas. Canvas reconnects preserve a healthy media connection.
- **Invite the voice agent.** The waveform opens the listener. Listen quietly produces text and canvas changes; Talk with me plays responses to that listener. Each participant can use a personal microphone session with attributable speech. A shared microphone mixes call audio and keeps speakers unknown; it cannot overlap personal listeners. Shared captions retain bounded recent room audio text.
- **Let the room follow the activity.** Contextual debate, sourced comparisons, standup dependencies, newcomer context and audience queues share the same native document. Start an activity using its contextual controls. Spoken work starts only for the exact task and dependency already authorized by its owner.
- **Keep working.** Codex work cards retain the human owner, progress, command receipts, changed files and shared result artifacts. Follow-up work continues in the card's saved workspace and thread. Execution is confined to a dedicated local workspace with networking disabled; this is not a grant of access to arbitrary host repositories.
- **Bring context.** Upload images or video, embed a YouTube URL or import a canvas through settings. **Export .tldr** downloads a portable drawing. **Save to Supabase** includes the activity record.
- **Use your browser agent.** Compatible browsers discover native WebMCP tools for the same room. Human editing, typed requests and voice share the authoritative document.

### Viewport pins

Right-click a canvas object and choose **Pin to view**, then a corner. Use the pin icon to return the same object. You can also say “Pin the timer to the top left” or “Unpin it.”

Browser agents can call `present_native_controls` with `{"command":"pin","corner":"top-left","ids":["shape:example"]}` or `{"command":"unpin","ids":["shape:example"]}`. Use actual IDs from `present_read_canvas` or omit IDs for the current selection. Both `present_read_canvas` and the `discover` command return `viewportPins`. These commands need an attached viewer. The separate room object field `pinned` governs expiry.

Drag a pin’s edge grip, focus it and use arrow keys, or say “Make the pinned timer smaller.” This only changes its display width. Small timers become live clock chips and other small pins become icons. Tap to expand. The pin’s context menu includes **Reset size**.

### Personal devices in the local preview

For a private Mini preview, set `PRESENT_PRIVATE_ROOM_URL` to its approved Tailscale HTTPS room URL in the local launcher. Browser visits to the loopback preview root or that room then open the private room, preserving focus and audience links. Use `?local=1` on the original loopback room URL for a local session. Even in that session, **Copy room link** gives you the private address. Other rooms and signed invites keep their original routes.

Use the same private HTTPS room URL on each device. The owner-only Tailscale gateway recognizes your login automatically. Starting a personal listener moves listening to this device after the previous microphone has released. The conference microphone stays independent.

Layout is local by default. Under **Room settings → Pins and presentation**, turn on **Sync layout on this device** on each of your own screens that should share pins, sizes, zoom and Focus Mode. Enable it on the source device first. The next device loads the saved view on joining or resuming. Pan independently while both screens are active. Use **Resume saved view** to catch up. Turning sync off keeps the current view locally.

**Present my view** is separate. Followers receive the presenter's camera. **Share pins with followers** includes visible pins for that presentation only. A direct local connection without Tailscale identity can still link manually under **Link my devices** using a five-minute, one-use code.

**Room settings → Room transcript** opens saved final captions without starting voice. Earlier captions are available within the room’s existing retention window. Private draft controls, screenshots and live partial captions remain on their originating device.

### Automatic retest MVP

When an owned request gets a matching Codex fix receipt, PRESENT tries the recorded single-object recolor or resize in an isolated editor. The check compares the resulting record and before/after pixels. The request card shares the verdict. Unsupported workflows, missing traces and unavailable original state require human testing. The original room object stays untouched. No request is sent by a replay.

## Architecture

One Node process owns one `TLSocketRoom` per loaded room. The browser uses tldraw sync; REST tools mutate that same store. `RoomState` is a projection, not another writable canvas database. Media has an independent lifecycle. Fast tools apply directly; durable work jobs retain their causal identity and executor receipts.

Native snapshots live in `.data/tldraw/`, media assets in `.data/assets/`, and private work execution state in `.data/work-jobs/`. The original prototype's `.data/rooms/` files are read-only migration inputs. Native snapshots are saved by atomic file replacement after a 150 ms debounce and flushed during normal shutdown. An abrupt process or disk failure can lose that unsaved window. Voice captions are persisted, bounded to 500 entries and 256 KB; old captions are explicitly marked as trimmed.

Generated applets run in opaque iframes with no network or device access. A small bridge provides shared JSON state, participant identity and atomic increments. MCP apps use the Apps SDK in a separate-origin sandbox with explicit server-side profile and session checks. Widget generation receives bounded context without host tools; actual Codex work uses its separate restricted workspace executor.

## Check

```sh
npm test
npm run typecheck
npm run lint
npm run build
npm run test:e2e
```

Browser tests use Playwright Chromium (`npx playwright install chromium`), or installed Chrome with `PRESENT_E2E_BROWSER_CHANNEL=chrome`. The local suite and invite suite use separate runtimes. Live provider/voice checks are separately bounded because they make real model calls. See [current QA results and exact smoke commands](docs/QA-2026-09-28.md).

The October [release story commands](scripts/release-story/README.md) add peer correction, a shared timer, disk readback and reload, plus bounded genuine coding with same-card continuation. Process recovery contracts kill and restart the actual server with a controlled executor and verify authorization without provider calls. The tldraw upgrade fixture verifies native 5.4 data under the current SDK. Earlier dependency choices are recorded in [the release notes](docs/releases/p0-dependency-decisions.md).

## Live canvas voice

`gpt-live-1.1` handles speech over WebRTC. The managed Responses backend uses `gpt-6.2-sol` with low reasoning and one `room_canvas` tool. The build requests `ultrafast` by default. Operators can set `PRESENT_VOICE_SERVICE_TIER=priority` or `default` for a project with different access. Capture results distinguish the requested tier from the tier reported by a completed delegation.

The tool uses editor geometry to place native shapes and existing instruments. It discovers connected MCP Apps on demand. A configured tool needs an actual `ui://` resource to appear on the canvas. Debate lives on the canvas. The Add menu, Activities, the composer, and voice use the same widget. The scorecard exports claims, scores, and saved discussion. Prior Debate Desk content is preserved in **Tools & sources**.

Right-click the waveform or open **More room controls → Voice options** before starting the listener. **Shared microphone** mixes this microphone with the incoming call tracks. The transcript leaves speakers unattributed. Use one shared listener for a group. Turn on **Visualize conversation** to let PRESENT illustrate agreed sequences and decisions without a direct request. It starts off. Switch between **Listen quietly** and **Talk with me** while listening. The switch controls local playback. Muting replies leaves the input active and can still incur audio usage.

Voice writes editable text, freehand marks, shapes and connected flows. Existing sticky notes remain editable. Select a timer, task board or meeting brief to disambiguate it. Simple edits resolve the selected or uniquely matching widget on the current page. For example, say “PRESENT, pause the standup timer” or “PRESENT, mark review screenshots done.” An unambiguous pause or resume can execute as soon as the caption settles. A later matching delegation reuses the receipt. A fully specified Linear move still requires review, even when the room can prepare it without a planning call.

Personal voice keeps up to nine seconds of its selected microphone in a temporary in-memory buffer. If dictated text differs from a proposed label, the listener can send that short segment to OpenAI to check the words. Shared sessions use the normal transcript. **Follow the conversation** separately processes participant captions for the activity. Recognized addressed controls stay in the transcript and skip that extra interpretation.

## Previous rooms

In the local profile, **Room settings → Save to Supabase** saves a checkpoint of
the synced canvas, saved captions, and uploaded room media. **Previous rooms**
opens rooms saved by this preview or restores a Supabase checkpoint on a fresh
preview. **Export .tldr** downloads a portable file.

**Version history** lists distinct saved snapshots. Saving unchanged state does
not add another version. **Restore as copy** gives the snapshot a new room ID and
clears execution authorizations. It leaves the original live room and its later
versions in place. The copy is saved locally until someone saves it to Supabase.
Restoring requires the versioned snapshot and its original media.

For cloud saves, apply both migrations in `supabase/migrations` to the PRESENT Supabase
project and create a private `present-native-room-media` bucket with a 25 MiB
file limit. Set `PRESENT_SUPABASE_URL` and `PRESENT_SUPABASE_SERVICE_ROLE_KEY`
on the local server. Use the same `PRESENT_ROOM_LIBRARY` value on trusted
previews that should share a library. The default is `present-personal`.

## Hosting boundary

Local mode binds loopback and checks Host/Origin. Network hosting requires the signed invitation profile and one durable Node server that owns the native rooms. See [cloud readiness](docs/cloud-readiness.md) and [room access](docs/room-access.md). Shared room data is visible to participants; hiding a card does not make its content private. Hosted work captures per-job signed authorization, aborts on revocation, and requires explicit authorized resume after restart. A configured execution provider is still required.

`PRESENT_MODEL_TRANSPORT=openai` explicitly enables paid server-side Responses planning with `OPENAI_API_KEY`. The local Codex subscription adapter is separately configured. Cerebras is optional. Hosted UI requires a valid `VITE_TLDRAW_LICENSE_KEY` at build time. Synthetic microphone runs and physical-device meetings have separate acceptance criteria.

The Mini preview is owned by launchd through `node scripts/preview.mjs start|stop|restart|status`. Test runtimes use a separate `PRESENT_DATA_DIRECTORY`; ordinary browser tests default to port 4320, separate from the preview on 4318. See the contextual verification document for exact preview and SSH-forward instructions.

### Connected apps and Linear

Try **+ → Standup check-in**. Each participant can update their own entry in
the shared app. For a second panel, look up issues using **Linear issues via Codex**
and choose **Add issue board to canvas**. This publishes a filterable snapshot.
Later changes in Linear require another lookup. **+ → Build an app** starts a
draft for a generated widget.

For bundled MCP Apps, register a view, inputs, state validator and optional
actor-scoped actions in [shared/room-apps.ts](shared/room-apps.ts). Add UI to
[the sandbox view](src/widgets/room-app-view.ts) and a launcher when needed.
The [local server](server/mcp/room-apps.ts) registers resources over an in-memory
transport. The host binds each call to a room, actor, shape and app session.
Only validated shared values go into a widget. Rebuild the assets after editing
the view and restart the preview to reload its cached bundle. Test with two
participants, a view change and a version restore. See [the comparison tests](tests/e2e/invisible-os.spec.ts).

Weather, Research, YouTube search, Standup check-in and Linear use that bridge.
The forecast uses [Open-Meteo](https://open-meteo.com/en/docs). Research and
video discovery call the existing server-side web search service when requested.
After a search, the host can add a cited document or a player to the canvas.
Drawing, media tracks, history and reviewed work stay with the room host.

Open **Room settings → Connected apps** in the local preview. The same panel is
available through **+ → Connected app → Manage connected apps**.

Choose **Browse Codex apps** to run a request with any app your signed-in Codex
account can call. Or type or say “Use GitHub to find open issues about canvas
zoom.” The requested app task runs through Codex. Results open privately in
Connected apps. Select an account if the app has multiple linked accounts.
Review the exact action in the browser before approving an external change.

Choose a connected Codex Linear workspace for this room. Then open **+ → Connected app → Linear issues via Codex** or ask the voice agent to look up an issue ID or search term in Linear. Typed lookups appear in a private panel; **Add results to canvas** shares the projected fields. The local Codex app server reuses the selected connection for issue lookup.

For **Standup** profile enrichment, connect a read-only Linear personal API key and use **Standup → Connect my work**
to look up your profile. PRESENT checks the key with Linear before saving it in
the preview’s private settings directory. A server-supplied `LINEAR_API_KEY`
continues to take precedence.

For a custom MCP App, enter a public HTTPS Streamable HTTP endpoint and a
bearer token if the provider requires one. Discover its tools, then select a
tool with a canvas view and any companion tools it needs. Once connected, the
view appears in **+ → Connected app**. Bundle the UI assets with the app.

Server operators can also set `PRESENT_MCP_PROFILES_FILE` to a private JSON
profile file. Profiles use an `id`, `title`, `url`, `tools` allowlist, and
optional server-only `headers` and `cspOrigins`. These profiles remain managed
by the server. Settings changes apply to the local preview where you make them.

### Live debate research

On this branch, use a shared microphone in **Debate** with **Follow the conversation** and **Bring in sources automatically** enabled. A model extracts arguments from saved captions with exact supporting words. The shared mic leaves speaker identity unknown. The first research-worthy claim per motion can start a public web search from the activity engine. Primary material and independent coverage are searched concurrently. The agent chooses linked references from the returned citations and draws a comparison beneath the debate. These are model assessments. Open the sources before relying on them. Turn automatic sources off to prevent new lookups. Set PRESENT_DEBATE_MODEL=legacy to restore the earlier room context path.

Select a poll on the same page from the audience control. Use the simulation checkbox for test votes. **Claims & scores** includes the current tally, argument index and JSON export. Participant votes never set the judges’ scores. See the [podcast benchmark](scripts/debate-trial/README.md).
