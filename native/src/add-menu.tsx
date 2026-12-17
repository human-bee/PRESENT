import { useEffect, useRef, useState } from 'react';
import { CAPABILITIES, type CapabilityKind } from '../shared/capabilities';
import { Icon, type IconName } from './icons';
import type { createStarter } from './widgets/presets';
import { ClassicLibrary, type ClassicName } from './classic-library';
import { ROOM_APPS } from '../shared/room-apps';
import type { McpProfileSummary } from '../shared/mcp-app';

export type AddKind = Parameters<typeof createStarter>[0] | CapabilityKind;
const extras: [AddKind, IconName, string, string][] = [
  ['note', 'note', 'A thought', 'Native sticky note'], ['timer', 'timer', 'A moment', 'A shared timer'],
  ['teleprompter', 'eye', 'A voice', 'Find your flow'], ['poll', 'spark', 'A question', 'Vote together'],
  ['synth', 'sound', 'A sound', 'Play together'],
];
const essentials = new Set<AddKind>(['note', 'timer', 'poll', 'document', 'kanban', 'debate']);
const instruments: [AddKind, IconName, string, string][] = [
  ...extras,
  ...CAPABILITIES.map((item): [AddKind, IconName, string, string] => [item.kind, item.kind === 'cards' || item.kind === 'dice' ? 'dice' : 'note', item.title, item.description]),
];
export type McpPlacement = { roomId: string; actor: string; position: (size?: { w: number; h: number }) => { x: number; y: number }; pageId?: () => string | undefined; onAdded: (id: string) => void };
export async function addRoomApp(placement: McpPlacement, serverProfile: string, toolName: string, toolInput: Record<string, unknown>) {
  const response = await fetch('/api/mcp/create', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ roomId: placement.roomId, actor: placement.actor, serverProfile, toolName, toolInput,
      position: placement.position({ w: 520, h: 440 }), pageId: placement.pageId?.() }),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The app could not be added.');
  placement.onAdded(result.objectId);
}
function AddMcpApp({ placement, manageApps, openLinear, openCodexApps }: { placement: McpPlacement; manageApps?: () => void; openLinear?: () => void; openCodexApps?: () => void }) {
  const [profiles, setProfiles] = useState<McpProfileSummary[]>([]), [profileId, setProfileId] = useState(''), [tool, setTool] = useState(''), [input, setInput] = useState('{}'), [error, setError] = useState(''), [loading, setLoading] = useState(true), [saving, setSaving] = useState(false);
  const busy = useRef(false);
  useEffect(() => {
    const controller = new AbortController();
    void fetch('/api/mcp/profiles', { signal: controller.signal }).then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Apps could not load.'); const remote = (result.profiles as McpProfileSummary[]).filter(profile => profile.id !== ROOM_APPS); setProfiles(remote); setProfileId(remote[0]?.id ?? ''); setTool(remote[0]?.tools[0] ?? ''); }).catch(cause => { if (!controller.signal.aborted) setError(cause.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, []);
  async function submit() {
    if (busy.current || !profileId || !tool) return;
    busy.current = true; setSaving(true); setError('');
    try {
      const toolInput: unknown = JSON.parse(input);
      if (!toolInput || typeof toolInput !== 'object' || Array.isArray(toolInput)) throw new Error('Tool input must be a JSON object.');
      await addRoomApp(placement, profileId, tool, toolInput as Record<string, unknown>);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The app could not be added.'); }
    finally { busy.current = false; setSaving(false); }
  }
  return <form aria-label="Add MCP App" style={{ display: 'grid', gap: 7, padding: '8px 12px' }} onSubmit={event => { event.preventDefault(); void submit(); }}>
    {openCodexApps && <button type="button" onClick={openCodexApps}>Codex Apps · Plugin discovery</button>}
    {openLinear && <button type="button" onClick={openLinear}>Linear issues via Codex</button>}
    {manageApps && <button type="button" onClick={manageApps}>Manage connected apps</button>}
    {loading ? <small>Loading apps…</small> : !profiles.length ? <small>{manageApps ? 'Canvas widgets appear here after you add a custom MCP App with a view.' : 'Apps appear here after the room server adds an MCP App profile.'}</small> : <>
      <label>App<select aria-label="MCP app profile" value={profileId} onChange={event => { const profile = profiles.find(item => item.id === event.target.value); setProfileId(profile?.id ?? ''); setTool(profile?.tools[0] ?? ''); }}>{profiles.map(profile => <option key={profile.id} value={profile.id}>{profile.title}</option>)}</select></label>
      <label>Tool<select aria-label="MCP app tool" value={tool} onChange={event => setTool(event.target.value)}>{profiles.find(profile => profile.id === profileId)?.tools.map(name => <option key={name} value={name}>{name}</option>)}</select></label>
      <label>Tool input (JSON)<textarea aria-label="MCP tool input" rows={3} maxLength={12000} value={input} onChange={event => setInput(event.target.value)} style={{ width: '100%', fontFamily: 'monospace' }}/></label>
      <button type="submit" disabled={saving || !tool}>{saving ? 'Adding app…' : 'Add app'}</button>
    </>}
    {error && <small role="alert" style={{ color: '#9b493c' }}>{error}</small>}
  </form>;
}
export function AddMenu({ initialLibrary, chooseClassic, buildApp, add, upload, video, work, featureRequest, workspace, plan, makeTogether, manageApps, openLinear, openCodexApps, mcp }: { initialLibrary?:boolean; chooseClassic?: (key: ClassicName, pick: (which:'mcp'|'video')=>void)=>Promise<void>; buildApp: () => void; openLinear?: () => void; openCodexApps?: () => void; manageApps?: () => void; featureRequest: () => void; workspace?: (tab:'threads'|'web')=>void; plan: () => void; makeTogether?: () => void; add: (kind: AddKind) => void; upload: (files: File[]) => void; video: (url: string) => void; work: () => void; mcp?: McpPlacement }) {
  const [url, setUrl] = useState('');
  const [library,setLibrary]=useState(!!initialLibrary);
  const [showApps, setShowApps] = useState(false);
  const [appPending, setAppPending] = useState(false);
  const [appError, setAppError] = useState('');
  async function addCheckIn() {
    if (!mcp || appPending) return;
    setAppPending(true);
    setAppError('');
    try { await addRoomApp(mcp, ROOM_APPS, 'standup', {}); }
    catch (error) { setAppError(error instanceof Error ? error.message : 'The check-in could not open.'); }
    finally { setAppPending(false); }
  }
  const renderInstrument = ([kind, icon, title, description]: [AddKind, IconName, string, string]) => <button type="button" key={kind} onClick={() => add(kind)}><Icon name={icon}/><span>{title}<small>{description}</small></span></button>;
  if(library && chooseClassic) return <div className="popover library-popover overlay"><ClassicLibrary back={()=>setLibrary(false)}
    choose={key=>chooseClassic(key,which=>{
      setLibrary(false); setShowApps(which==='mcp');
      requestAnimationFrame(()=>document.querySelector<HTMLElement>(which==='video'?'.video-link-entry input':'.add-menu form[aria-label="Add MCP App"] select')?.focus());
    })}/></div>;
  return <div className="popover add-menu overlay" aria-label="Add to the canvas">
    {instruments.filter(([kind]) => essentials.has(kind)).map(renderInstrument)}
    {workspace && <>
      <button type="button" onClick={()=>workspace('threads')} aria-label="Open Codex"><Icon name="layers"/><span>Codex<small>Threads, project files and replies</small></span></button>
      <button type="button" onClick={()=>workspace('web')} aria-label="Search public web"><Icon name="spark"/><span>Public web<small>Research with citations</small></span></button>
    </>}
    <button type="button" onClick={featureRequest} aria-label="Request a feature"><Icon name="note"/><span>Request a feature<small>Draft, submit and retest</small></span></button>
    <button type="button" onClick={plan} aria-label="Plan and review"><Icon name="layers"/><span>Plan and review<small>Open the shared planning brief</small></span></button>
    {mcp && <><button type="button" aria-expanded={showApps} onClick={() => setShowApps(!showApps)}><Icon name="spark"/><span>Connected app<small>Choose an available app</small></span></button>{showApps && <AddMcpApp placement={mcp} manageApps={manageApps} openLinear={openLinear} openCodexApps={openCodexApps}/>}</>}
    {manageApps && <button type="button" disabled={appPending} onClick={() => void addCheckIn()}><Icon name="layers"/><span>Standup check-in<small>Share progress and blockers</small></span></button>}
    <button type="button" onClick={buildApp}><Icon name="spark"/><span>Build an app<small>Describe an interactive widget</small></span></button>
    {chooseClassic && <button type="button" onClick={()=>setLibrary(true)}><Icon name="rooms"/><span>Classic library<small>Browse all 25 tools</small></span></button>}
    {appError && <small role="alert">{appError}</small>}
    <details className="add-menu-more"><summary>More instruments</summary>
      <div className="add-menu-extra">
        {instruments.filter(([kind]) => !essentials.has(kind)).map(renderInstrument)}
        <button type="button" disabled={!makeTogether} onClick={makeTogether}>
          <Icon name="spark"/><span>Make something together<small>Generate a shared constellation</small></span>
        </button>
      </div>
    </details>
    <label className="asset-upload"><Icon name="plus"/> Image or video<input type="file" accept="image/*,video/*" multiple onChange={event => { upload(Array.from(event.currentTarget.files ?? [])); event.currentTarget.value = ''; }}/></label>
    <button type="button" onClick={work}><Icon name="spark"/><span>A commitment<small>Assign it, start work, keep the result</small></span></button>
    <form className="video-link-entry" onSubmit={event => { event.preventDefault(); if (url.trim()) video(url); }}><input aria-label="YouTube link" value={url} onChange={event => setUrl(event.target.value)} placeholder="Paste a YouTube link…" maxLength={2048}/><button type="submit" disabled={!url.trim()}>Add video</button></form>
  </div>;
}
