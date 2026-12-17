import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { flushSync } from 'react-dom';
import { Icon } from './icons';

export type AskHandle = { focus: () => void; blur: () => void };

type Props = {
  ref: Ref<AskHandle>;
  prompt: string;
  setPrompt: (text: string) => void;
  selected: boolean;
  busy: boolean;
  disabled: boolean;
  panelOpen: boolean;
  closePanel: () => void;
  submit: () => Promise<void>;
};

// Hover is a preview only. Explicit activation keeps the field open when
// the pointer returns to the canvas, until dismissal or a change of focus.
export function AskPresent({ ref, prompt, setPrompt, selected, busy, disabled, panelOpen, closePanel, submit }: Props) {
  const [mode, setMode] = useState<'closed' | 'preview' | 'editing'>('closed');
  const root = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const leave = useRef<ReturnType<typeof setTimeout>>(undefined);
  const open = mode !== 'closed' && !panelOpen;
  const close = () => { clearTimeout(leave.current); setMode('closed'); };
  const edit = () => {
    // iPad needs the focus call in the same user gesture that reveals the field.
    flushSync(() => { closePanel(); setMode('editing'); });
    field.current?.focus({ preventScroll: true });
  };
  useImperativeHandle(ref, () => ({ focus: edit, blur: close }));
  useEffect(() => {
    if (panelOpen) close();
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (!root.current?.contains(event.target as Node)) close();
    };
    document.addEventListener('pointerdown', outside, true);
    return () => {
      clearTimeout(leave.current);
      document.removeEventListener('pointerdown', outside, true);
    };
  }, [open, panelOpen]);

  return <div ref={root} className="ask-room"
    onPointerEnter={event => {
      clearTimeout(leave.current);
      if (event.pointerType === 'mouse' && !event.buttons && !panelOpen && !open) setMode('preview');
    }}
    onPointerLeave={() => {
      // Allow diagonal travel over a status chip to the field.
      if (mode === 'preview') leave.current = setTimeout(() => setMode(current => current === 'preview' ? 'closed' : current), 180);
    }}
    onBlur={event => { if (!event.currentTarget.contains(event.relatedTarget)) close(); }}>
    <button type="button" className="dock-button ask-trigger" data-draft={prompt.trim() ? true : undefined}
      aria-label="Ask PRESENT" aria-expanded={open} aria-controls={open ? 'room-composer' : undefined}
      aria-keyshortcuts="Meta+K Control+K" onClick={mode === 'editing' ? close : edit}>
      <Icon name="chat" size={19}/>
    </button>
    {open && <form id="room-composer" className={busy ? 'composer thinking' : 'composer'}
      onSubmit={event => { event.preventDefault(); if (!disabled) { close(); void submit(); } }}>
      <input ref={field} aria-label="Ask the room" value={prompt} autoComplete="off" maxLength={3000}
        placeholder={selected ? 'Ask about this selection…' : 'Ask PRESENT…'}
        onFocus={() => setMode('editing')} onChange={event => setPrompt(event.target.value)}/>
      <button className="send" type="submit" aria-label="Create with agent" disabled={disabled}
        onMouseDown={event => event.preventDefault()}>
        <Icon name="arrow" size={18}/>
      </button>
    </form>}
  </div>;
}
