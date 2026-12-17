const key = 'present:microphone-id';
export function savedMicrophone() { return localStorage.getItem(key); }
export function saveMicrophone(id: string) { localStorage.setItem(key, id); window.dispatchEvent(new Event('present:microphone-change')); }

// The experimental listener is an explicit local build. No query parameter can enable it.
export const gameVoiceLab = import.meta.env?.MODE === 'development' && import.meta.env?.VITE_PRESENT_GAME_LAB === '1';

export function localAppleMobileDevice(platform: string, agent: string, touches: number) {
  return /iPhone|iPad|iPod/i.test(platform) || /iPhone|iPad|iPod/i.test(agent) ||
    (platform === 'MacIntel' && touches > 1);
}

export function isSelectableMicrophone(device: MediaDeviceInfo) {
  if (!gameVoiceLab) return !/iphone/i.test(device.label);
  if (/continuity/i.test(device.label)) return false;
  return !/iphone/i.test(device.label) ||
    localAppleMobileDevice(navigator.platform, navigator.userAgent, navigator.maxTouchPoints);
}

export async function listMicrophones() {
  const devices = await navigator.mediaDevices?.enumerateDevices();
  return (devices ?? []).filter(device => device.kind === 'audioinput' && device.deviceId && !['default', 'communications'].includes(device.deviceId));
}

export function preferredMicrophone(devices: MediaDeviceInfo[], saved: string | null) {
  return saved ? devices.find(device => device.deviceId === saved) : devices.find(device => /macbook|built.?in|internal microphone/i.test(device.label) && !/iphone/i.test(device.label) && isSelectableMicrophone(device));
}

export async function requestMicrophoneAccess() {
  const media = navigator.mediaDevices;
  if (!media?.getUserMedia) throw new Error('This browser window cannot access a microphone.');
  const probe = await media.getUserMedia({ audio: true, video: false });
  try { return await listMicrophones(); }
  finally { for (const track of probe.getTracks()) track.stop(); }
}

export const noiseSetting = 'present:voice-noise';
export function suppressNoise() { return localStorage.getItem(noiseSetting) !== 'off'; }
export async function microphoneConstraints(): Promise<{ deviceId: { exact: string }; echoCancellation: boolean; noiseSuppression: boolean }> {
  const chosen = preferredMicrophone(await listMicrophones(), savedMicrophone());
  if (!chosen) throw new Error('Choose a microphone in voice settings. PRESENT will not switch to the system default.');
  if (!isSelectableMicrophone(chosen)) throw new Error('iPhone microphone is disabled. Choose another microphone in voice settings.');
  saveMicrophone(chosen.deviceId);
  return { deviceId: { exact: chosen.deviceId }, echoCancellation: true, noiseSuppression: suppressNoise() };
}
