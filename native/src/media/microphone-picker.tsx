import { useEffect, useRef, useState } from 'react';
import {
  isSelectableMicrophone,
  listMicrophones,
  preferredMicrophone,
  requestMicrophoneAccess,
  savedMicrophone,
  saveMicrophone,
} from './microphone';
import './microphone-picker.css';

function accessMessage(error: unknown, kind: string) {
  const title = kind === 'camera' ? 'Camera' : 'Microphone';
  if (!(error instanceof Error)) return `${title} access failed. Try again.`;
  if (error.name === 'NotAllowedError' || error.name === 'PermissionDeniedError')
    return `${title} access was blocked. Allow it in your browser or app settings, then try again.`;
  if (error.name === 'NotFoundError') return `No ${kind} was found. Check your devices and try again.`;
  if (error.name === 'NotReadableError')
    return `The ${kind} is busy or unavailable. Check other apps and try again.`;
  return error.message;
}

export function MicrophonePicker({ disabled = false }: { disabled?: boolean }) {
  return <DevicePicker disabled={disabled} />;
}

async function cameras() {
  const devices = await navigator.mediaDevices?.enumerateDevices();
  return (devices ?? []).filter((d) => d.kind === 'videoinput' && d.deviceId);
}

async function revealCameras() {
  if (!navigator.mediaDevices?.getUserMedia) throw new Error('Camera access is unavailable.');
  const probe = await navigator.mediaDevices.getUserMedia({ video: true, audio: false });
  try {
    return await cameras();
  } finally {
    probe.getTracks().forEach((track) => {
      track.stop();
    });
  }
}

type Camera = { current?: string; select: (id: string) => Promise<void> };
export function DevicePicker({ disabled = false, camera }: { disabled?: boolean; camera?: Camera }) {
  const video = !!camera;
  const kind = video ? 'camera' : 'microphone';
  const title = video ? 'Camera' : 'Microphone';
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selected, setSelected] = useState(() => (video ? null : savedMicrophone()));
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const requesting = useRef(false);
  const lookup = useRef(0);
  useEffect(() => {
    const refresh = () => {
      if (requesting.current) return;
      const request = ++lookup.current;
      void (video ? cameras() : listMicrophones())
        .then((next) => {
          if (lookup.current === request) setDevices(next);
        })
        .catch(() => {});
    };
    const sync = () => {
      if (!video) setSelected(savedMicrophone());
    };
    refresh();
    navigator.mediaDevices?.addEventListener('devicechange', refresh);
    window.addEventListener('present:microphone-change', sync);
    window.addEventListener('storage', sync);
    return () => {
      lookup.current++;
      navigator.mediaDevices?.removeEventListener('devicechange', refresh);
      window.removeEventListener('present:microphone-change', sync);
      window.removeEventListener('storage', sync);
    };
  }, [video]);
  const available = video ? devices : devices.filter(isSelectableMicrophone);
  const needsAccess = !available.some((device) => device.label.trim());
  const chosen = camera
    ? available.find((d) => d.deviceId === camera.current)
    : preferredMicrophone(available, selected);
  const label = (device: MediaDeviceInfo) =>
    device.label.replace(/\s*\([^)]*\)\s*$/, '') || 'Unnamed ' + kind;

  async function revealDevices() {
    if (disabled || requesting.current) return;
    requesting.current = true;
    const request = ++lookup.current;
    setBusy(true);
    setMessage('');
    try {
      const next = video ? await revealCameras() : await requestMicrophoneAccess();
      if (lookup.current === request) {
        setDevices(next);
        if (video ? !next.length : !next.some(isSelectableMicrophone))
          setMessage('No compatible ' + kind + 's were found.');
      }
    } catch (error) {
      if (lookup.current === request) setMessage(accessMessage(error, kind));
    } finally {
      requesting.current = false;
      if (lookup.current === request) setBusy(false);
    }
  }

  return (
    <div
      className="mic-picker"
      onKeyDown={(event) => {
        if (event.key === 'Escape') setOpen(false);
      }}
      onBlur={(event) => {
        if (!requesting.current && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        type="button"
        className="mic-picker-trigger"
        aria-label={title + ' device'}
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
          if (!open && needsAccess && !message) void revealDevices();
        }}
      >
        <span className="mic-picker-label">{video ? 'Camera' : 'Mic'}</span>
        <span className="mic-picker-name">
          {chosen ? label(chosen) : selected ? 'Saved mic unavailable' : 'Choose ' + kind}
        </span>
        <span aria-hidden="true">{open ? '⌃' : '⌄'}</span>
      </button>
      {open && (
        <div className="mic-picker-menu" role="group" aria-label={'Choose ' + kind} aria-busy={busy}>
          {busy && <small role="status">Waiting for {kind} access…</small>}
          {!busy &&
            available.map((device) => (
              <button
                type="button"
                key={device.deviceId}
                disabled={disabled}
                aria-pressed={chosen?.deviceId === device.deviceId}
                onClick={() => {
                  if (camera) void camera.select(device.deviceId);
                  else saveMicrophone(device.deviceId);
                  setOpen(false);
                }}
              >
                <span>{label(device)}</span>
                <span aria-hidden="true">{chosen?.deviceId === device.deviceId ? '✓' : ''}</span>
              </button>
            ))}
          {!busy && message && <small role="status">{message}</small>}
          {!busy && !disabled && (needsAccess || message) && (
            <button type="button" onClick={() => void revealDevices()}>
              {(message ? 'Retry ' : 'Allow ') + kind + ' access'}
            </button>
          )}
          {disabled && <small>Stop listening before changing microphones.</small>}
        </div>
      )}
    </div>
  );
}
