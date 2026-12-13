// Cinna desktop interaction feedback. Only direct actions can start a sound.
// Generated one-shots avoid an asset fetch or a persistent audio stream.
const key = 'cinna.interaction-sound';
let allowed: boolean | undefined;
let audio: AudioContext | undefined;
let idle: number | undefined;

export function soundEnabled() {
  if (allowed === undefined) {
    try {
      allowed = localStorage.getItem(key) !== 'off';
    } catch {
      allowed = false;
    }
  }
  return allowed;
}

function stopAudio() {
  if (idle !== undefined) window.clearTimeout(idle);
  idle = undefined;
  const device = audio;
  audio = undefined;
  window.removeEventListener('blur', stopAudio);
  document.removeEventListener('visibilitychange', stopAudio);
  if (device && device.state !== 'closed') void device.close().catch(() => {});
}

export function setSound(value: boolean) {
  allowed = value;
  if (!value) stopAudio();
  try {
    localStorage.setItem(key, value ? 'on' : 'off');
  } catch {
    // In-memory preference still applies in restricted storage.
  }
}

const profiles = {
  seek: [930, 0.027, 0.033],
  switch: [680, 0.021, 0.012],
  card: [1230, 0.042, 0.025],
} as const;

export function feedback(kind: keyof typeof profiles) {
  if (!soundEnabled() || document.hidden || !document.hasFocus() || !window.AudioContext) return;
  try {
    audio ??= new AudioContext({ latencyHint: 'interactive' });
    const ctx = audio;
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    if (idle !== undefined) window.clearTimeout(idle);
    idle = window.setTimeout(stopAudio, 900);
    window.addEventListener('blur', stopAudio);
    document.addEventListener('visibilitychange', stopAudio);
    const [pitch, gap, noise] = profiles[kind];
    const rate = 48000;
    const buffer = ctx.createBuffer(1, rate / 8, rate);
    const wave = buffer.getChannelData(0);
    let air = 0;
    const hit = (s: number, f: number) => {
      if (s < 0) return 0;
      const phase = 2 * Math.PI * s * f;
      return Math.exp(-142 * s) * (Math.sin(phase) * 0.079 + Math.sin(phase * 2.34) * 0.032);
    };
    for (let i = 0; i < wave.length; i++) {
      const t = i / rate;
      air += (2 * Math.random() - 1 - air) * 0.23;
      const slide = (1 - Math.exp(-t * 500)) * Math.exp(-t * 51);
      wave[i] = hit(t, pitch) + 0.56 * hit(t - gap, pitch * 0.72) + air * noise * slide;
    }
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    src.start();
  } catch {
    stopAudio();
  }
}
