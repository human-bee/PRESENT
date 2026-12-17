import { gameVoiceLab, noiseSetting, suppressNoise } from './media/microphone';
import './game-voice.css';
import { MicrophonePicker } from './media/microphone-picker';
import { voiceModels, type AgentProvider, type ComposerOptions } from '../shared/agent-models';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { Icon } from './icons';
import { useVoice } from './voice/use-voice';
import type { CanvasContextProvider } from '../shared/canvas-commands';
import type { Editor } from 'tldraw';
import { VoiceTranscriptView } from './voice/transcript-view';

const MIC_SHORTCUT_KEY = 'Y';
const MIC_SHORTCUT = `Control+Shift+${MIC_SHORTCUT_KEY}`;

export function VoiceControl({ connected = true, voiceConfig, roomId, selfId, position, audioStreams, canvasContext, provider, generationOptions, contextSourceIds, open, setOpen, editor, callMic, toggleCallMic, onVoiceActiveChange, onFeatureRequest, children }: {
  voiceConfig?: unknown; connected?: boolean;
  editor: Editor | null;
  roomId: string; selfId: string; position: () => { x: number; y: number }; audioStreams: MediaStream[];
  provider: AgentProvider; generationOptions: ComposerOptions; contextSourceIds: string[];
  canvasContext?: CanvasContextProvider;
  open: boolean; setOpen: (open: boolean) => void;
  onVoiceActiveChange: (active: boolean) => void;
  callMic: boolean; toggleCallMic: () => Promise<void>; onFeatureRequest: () => void; children: ReactNode;
}) {
  const [mode, setMode] = useState<'ambient' | 'conversation'>('ambient');
  const tier = voiceConfig && typeof voiceConfig === 'object' && 'serviceTier' in voiceConfig ? voiceConfig.serviceTier : undefined;
  const speed = tier === 'ultrafast' ? 'Ultrafast' : tier === 'priority' ? 'Fast' : tier === 'default' ? 'Standard' : '';
  const [visuals,setVisuals] = useState(false);
  const [capture, setCapture] = useState<'personal' | 'shared'>(gameVoiceLab ? 'shared' : 'personal');
  // Placement scans only when an actual voice action needs it, not on every caption render.
  const voice = useVoice(roomId, { selfId, visuals, viewport: position, audioStreams, mode, capture, name: localStorage.getItem('present:name') || 'Participant', canvasContext, provider, generationOptions, contextSourceIds });
  const active = voice.status !== 'idle' && voice.status !== 'error';
  const [holdMode, setHoldMode] = useState(false);
  const [noise, setNoise] = useState(suppressNoise);
  const hold = useRef<number | 'keyboard' | null>(null);
  const release = () => {
    if (hold.current === null) return;
    hold.current = null;
    voice.muteInput(true);
  };
  const releaseFromWindow = useEffectEvent(release);
  useEffect(() => {
    if (!holdMode || !active) return;
    const up = () => releaseFromWindow();
    const hide = () => { if (document.hidden) up(); };
    window.addEventListener('blur', up);
    document.addEventListener('visibilitychange', hide);
    return () => {
      up();
      window.removeEventListener('blur', up);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [holdMode, active]);
  const voiceActive = (voice.status === 'listening' || voice.status === 'thinking') && !voice.inputMuted && !voice.error;
  useEffect(() => { onVoiceActiveChange(voiceActive); }, [onVoiceActiveChange, voiceActive]);
  const [restoreCall, setRestoreCall] = useState(false);
  const micOn = callMic || (active && !holdMode && !voice.inputMuted);
  const agentOnly = active && !holdMode && !callMic && !restoreCall;
  const microphone = agentOnly ? 'agent microphone' : 'microphone';
  const micLabel = active ? `${micOn ? 'Mute' : 'Unmute'} ${microphone}` : `Turn microphone ${callMic ? 'off' : 'on'}`;
  const micTogglePending = useRef(false);
  const toggleMic = async () => {
    if (micTogglePending.current) return;
    micTogglePending.current = true;
    try {
      if (!active || holdMode) {
        setRestoreCall(false);
        await toggleCallMic();
      } else if (micOn) {
        setRestoreCall(previous => previous || callMic);
        voice.muteInput(true);
        if (callMic) await toggleCallMic();
      } else {
        voice.muteInput(false);
        setRestoreCall(false);
        if (restoreCall) await toggleCallMic();
      }
    } finally {
      micTogglePending.current = false;
    }
  };
  const toggleMicFromShortcut = useEffectEvent(() => { void toggleMic(); });
  useEffect(() => {
    if (!selfId || gameVoiceLab) return;
    const keyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || !event.ctrlKey || !event.shiftKey ||
        event.metaKey || event.altKey || event.key.toUpperCase() !== MIC_SHORTCUT_KEY) return;
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) toggleMicFromShortcut();
    };
    window.addEventListener('keydown', keyDown, true);
    return () => window.removeEventListener('keydown', keyDown, true);
  }, [selfId]);
  const caption = voice.error || (active && holdMode ? (voice.status === 'connecting' ? 'Connecting…' : voice.inputMuted ? 'Hold to talk' : 'Listening · release to mute') : voice.inputMuted ? 'Agent microphone muted' :
    voice.status === 'connecting' ? 'Joining the conversation…' :
    voice.status === 'thinking' ? 'Following your thought…' : 'Listening quietly');
  if (gameVoiceLab) {
    const quit = () => { setOpen(false); void voice.stop(); };
    const action = active ? 'Stop listening' : 'Set up voice';
    return <>
      <button type="button" data-action="listen" className={`game-voice-trigger${active ? ' active' : ''}`}
        aria-expanded={active ? undefined : open} aria-label={action} onClick={() => active ? quit() : setOpen(!open)}>
        <Icon name={active ? 'wave' : 'mic'} size={18}/>{action}
      </button>
      {!open && (active || voice.error) && <button type="button" className={`voice-caption${voice.error ? ' voice-error' : ''}`}
        aria-label="Show voice transcript" onClick={() => setOpen(true)}>
        <span className={`status-dot${active ? ' on' : ''}`}/>{caption}<Icon name="eye" size={15}/>
      </button>}
      {open && <aside className="popover voice-panel game-voice-panel" aria-label="Game voice">
        <div className="popover-heading"><h2>{active ? caption : 'Set up voice'}</h2>
          <button type="button" aria-label="Close transcript" onClick={() => setOpen(false)}><Icon name="close" size={20}/></button>
        </div>
        {!active && <>
          <MicrophonePicker/>
          <label className="voice-capture-mode">Microphone identity
            <select aria-label="Microphone identity" value={capture} onChange={event => setCapture(event.target.value as typeof capture)}>
              <option value="shared">Shared microphone · group</option>
              <option value="personal">Personal microphone · just me</option>
            </select>
          </label>
          <p className="voice-note">Describe the game, name the players and say what changes. PRESENT updates the board silently.</p>
          <p className="voice-note">Ask everyone before starting. Audio goes to OpenAI. The transcript is saved and shared with this room.</p>
          {!connected && <p role="status">Waiting for the room to reconnect…</p>}
          {voice.error && <p className="voice-error" role="alert">{voice.error}</p>}
          <button className="game-voice-start" type="button" disabled={!connected || !selfId}
            onClick={() => { voice.start(); setOpen(false); }}>Start listening</button>
        </>}
        <VoiceTranscriptView editor={editor} live={voice.transcript}/>
      </aside>}
    </>;
  }
  return <>
    <button type="button" data-action="mic" className={`dock-button${micOn ? ' active' : ''}`} aria-label={micLabel} aria-pressed={micOn}
      aria-keyshortcuts={selfId ? MIC_SHORTCUT : undefined} title={selfId ? `${micLabel} (${MIC_SHORTCUT})` : micLabel} onClick={toggleMic}>
      <Icon name={active && !micOn ? 'mic-off' : 'mic'}/>
    </button>
    {children}
    <button type="button" data-action="listen" className={`dock-button${active ? ' active' : ''}`} aria-label={active ? 'Stop listening' : 'Start listening'} aria-pressed={active} title={active ? 'Stop listening' : 'Let the agent listen'} onContextMenu={event => { event.preventDefault(); setOpen(true); }} disabled={!selfId} onClick={() => { setRestoreCall(false); if (active) void voice.stop(); else { setOpen(true); voice.start(holdMode); } }}><Icon name="wave"/></button>
    {active && holdMode && !voice.error && <button type="button" className="voice-caption push-talk"
      style={{touchAction:'none',userSelect:'none'}} aria-label="Hold to talk" aria-pressed={!voice.inputMuted}
      disabled={voice.status==='connecting'} onContextMenu={e=>e.preventDefault()}
      onPointerDown={e=>{ if (e.button!==0 || hold.current!==null) return; e.currentTarget.setPointerCapture(e.pointerId); hold.current=e.pointerId; voice.muteInput(false); }}
      onPointerUp={e=>{if(hold.current===e.pointerId)release()}} onPointerCancel={()=>release()} onLostPointerCapture={()=>release()}
      onKeyDown={e=>{if(e.code==='Space' && !e.repeat && hold.current===null){e.preventDefault();hold.current='keyboard';voice.muteInput(false)}}}
      onKeyUp={e=>{if(e.code==='Space')release()}} onBlur={()=>release()}><span className={voice.inputMuted?'status-dot':'status-dot on'}/>{caption}</button>}
    {((active && !holdMode) || voice.error) && <button type="button" className={`voice-caption${voice.error ? ' voice-error' : ''}`} aria-label="Show voice transcript" onClick={() => setOpen(!open)}><span className={`status-dot${voice.inputMuted ? '' : ' on'}`}/>{caption}<Icon name="eye" size={12}/></button>}
    {open && <aside className="popover voice-panel"><div className="popover-heading"><span className="popover-label">IN THE CONVERSATION</span><button type="button" aria-label="Close transcript" onClick={() => setOpen(false)}><Icon name="close" size={16}/></button></div><h2>Leave your hands free.</h2>
      <MicrophonePicker disabled={active}/>
      <div className="voice-modes">
        <button type="button" disabled={active} className={holdMode?'chosen':''} aria-pressed={holdMode}
          onClick={()=>{ if(!holdMode)setCapture('personal'); setHoldMode(!holdMode); }}>Push to talk {holdMode?'on':'off'}</button>
        <button type="button" disabled={active} className={noise?'chosen':''} aria-pressed={noise}
          onClick={()=>{localStorage.setItem(noiseSetting,noise?'off':'on');setNoise(!noise)}}>Noise suppression {noise?'on':'off'}</button>
      </div>
      <small className="voice-provider">{holdMode?'Hold the voice badge to talk on your selected mic. Your call mic stays separate.':'Browser noise suppression depends on your device.'} Change before starting.</small>
      <div className="voice-modes"><button type="button" className={mode === 'ambient' ? 'chosen' : ''} onClick={() => setMode('ambient')}>Listen quietly</button><button type="button" className={mode === 'conversation' ? 'chosen' : ''} onClick={() => setMode('conversation')}>Talk with me</button></div>
      <p className="voice-note">{mode === 'ambient' ? 'Ask to capture a thought, start a timer, or make something. Each person can join with their own microphone. A shared microphone keeps speakers unknown.' : 'You hear the agent here. Its canvas changes are shared with the room.'}</p>
      <label className="ambient-visuals"><input type="checkbox" aria-label="Visualize conversation" checked={visuals} disabled={active} onChange={e=>setVisuals(e.target.checked)}/> Visualize conversation</label>
      <small className="voice-provider">{visuals?'Captures clear decisions and sequences as native canvas marks. Change before listening.':'Direct requests only. Turn on before listening for ambient visuals.'}</small>
      <VoiceTranscriptView editor={editor} live={voice.transcript}/>
      <label className="voice-capture-mode">Microphone identity<select aria-label="Microphone identity" value={capture} disabled={holdMode} onChange={event => { setRestoreCall(false); void voice.stop(); setCapture(event.target.value as typeof capture); }}><option value="personal">My microphone: attribute speech to me</option><option value="shared">Room mix · selected mic and remote voices</option></select></label>
      <small className="voice-provider">{voiceModels.name} · {voiceModels.toolName} {speed} for tools</small>
      <button type="button" className="voice-feature-request" onClick={() => { setOpen(false); onFeatureRequest(); }}>Request a feature</button>
    </aside>}
  </>;
}
