import { navigateToRoom } from './identity';
import type { PeopleLayout } from './people';
import { RoomViewSettings } from './room-view';
import { ModelPicker } from './model-picker';
import type { AgentProvider, ComposerOptions } from '../shared/agent-models';
import type { RoomState } from '../shared/room';
import { useRef, useState } from 'react';
import type { Editor } from 'tldraw';
import { Icon } from './icons';
import { downloadTldrawFile, importTldrawFile } from './tldraw/file-io';
import { saveRoomToSupabase } from './room-library-panel';

export function Settings({ editor, openTranscript, openView, onError, name, setName, layout, setLayout, provider, setProvider, generationOptions, setGenerationOptions, webmcp, capabilities, room, close, manageApps, openLibrary, openVersions, connected, hosted = false }: {
  openTranscript?: () => void; openView?: () => void; layout: PeopleLayout; setLayout: (next: PeopleLayout) => void;
  editor: Editor | null; onError: (message: string) => void;
  name: string; setName: (s: string) => void; provider: AgentProvider; setProvider: (s: AgentProvider) => void;
  generationOptions: ComposerOptions; setGenerationOptions: (s: ComposerOptions) => void;
  webmcp: boolean; capabilities: Record<string, unknown>; room: RoomState; close: () => void; manageApps?: () => void; openLibrary?: () => void; openVersions?: () => void; connected: boolean; hosted?: boolean;
}) {
  const fileInput = useRef<HTMLInputElement>(null); const [fileBusy, setFileBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveStatus, setSaveStatus] = useState('');
  async function save() {
    if (!editor || !connected || saving) return;
    setSaving(true);
    setSaveStatus('');
    try {
      await saveRoomToSupabase(room.id, Object.values(editor.store.getStoreSnapshot('document').store));
      setSaveStatus('Saved to Supabase.');
    }
    catch (error) { onError(error instanceof Error ? error.message : 'This room could not be saved to Supabase.'); }
    finally { setSaving(false); }
  }
  async function download() {
    if (!editor || fileBusy) return; setFileBusy(true);
    try { await downloadTldrawFile(editor, room.title); }
    catch (error) { onError(error instanceof Error ? error.message : 'This room could not be exported.'); }
    finally { setFileBusy(false); }
  }
  async function importFile(file?: File) {
    if (!editor || !file || fileBusy) return; setFileBusy(true);
    try { await importTldrawFile(editor, file, room.id); close(); }
    catch (error) { onError(error instanceof Error ? error.message : 'This canvas could not be imported.'); }
    finally { setFileBusy(false); if (fileInput.current) fileInput.current.value = ''; }
  }
  return <aside className="popover settings-panel overlay" aria-label="Room settings"><div className="popover-heading"><h2>Room settings</h2><button type="button" aria-label="Close settings" onClick={close}><Icon name="close" size={16}/></button></div>
    <RoomViewSettings name={name} setName={setName} layout={layout} setLayout={setLayout}/>
    {!hosted && openLibrary && openVersions && <div className="settings-actions room-history">
      <button type="button" onClick={openVersions}><Icon name="history" size={16}/> Version history</button>
      <button type="button" onClick={openLibrary}><Icon name="rooms" size={16}/> Previous rooms</button>
    </div>}
    {openView && <div className="settings-actions room-history"><button type="button" onClick={openView}>
      <Icon name="screen" size={16}/> Pins and presentation
    </button>
      {openTranscript && <button type="button" onClick={openTranscript}><Icon name="wave" size={16}/> Room transcript</button>}
    </div>}
    <ModelPicker provider={provider} setProvider={setProvider} options={generationOptions} setOptions={setGenerationOptions} capabilities={capabilities}/>
    <p className="settings-note">These settings control the composer. Voice has its own model and speed.</p>
    <div className="connection-detail"><span className={`status-dot ${webmcp ? 'on' : ''}`}/><span>{webmcp ? 'Your browser agent can see this room' : 'Browser agent tools unavailable in this browser'}</span></div>
    {manageApps && <button type="button" className="settings-connections" onClick={manageApps}><Icon name="spark" size={16}/> Connected apps</button>}
    {!hosted && openLibrary && <button type="button" className="settings-connections" disabled={!editor || !connected || saving}
      onClick={() => void save()}><Icon name="note" size={16}/> {saving ? 'Saving…' : 'Save to Supabase'}</button>}
    {saveStatus && <p className="settings-note" role="status">{saveStatus}</p>}
    {!hosted && openLibrary && <p className="settings-note">Save a version to keep meeting history. A .tldr export leaves out activity history.</p>}
    <div className="settings-actions"><button type="button" disabled={!editor || fileBusy} onClick={download}><Icon name="download" size={16}/> Export .tldr</button><button type="button" disabled={!editor || fileBusy} onClick={() => fileInput.current?.click()}><Icon name="plus" size={16}/> Import a canvas</button><button type="button" onClick={() => navigateToRoom()}><Icon name="plus" size={16}/> A fresh room</button></div>
    <input ref={fileInput} type="file" accept=".tldr,.json,application/vnd.tldraw+json,application/json" aria-label="Import a .tldr file" hidden style={{ display: 'none' }} onChange={event => void importFile(event.target.files?.[0])}/>
    <small className="settings-footnote">Camera and microphone are yours to switch on. {hosted ? 'This room is hosted in the cloud. Access is controlled by signed invitations and room permissions.' : 'Room links give access to everyone holding them. This room is running on your computer.'}</small>
    <span className="sr-only">Agent status {JSON.stringify(capabilities)}</span>
  </aside>;
}
