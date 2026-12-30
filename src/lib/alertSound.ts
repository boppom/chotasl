export type AlertChimeType = 'signal' | 'entry' | 'book' | 'sl';

let audioCtx: AudioContext | null = null;

function getAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  const Ctx =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return null;
  if (!audioCtx) {
    audioCtx = new Ctx();
  }
  if (audioCtx.state === 'suspended') {
    audioCtx.resume().catch(() => {});
  }
  return audioCtx;
}

export function playAlertChime(type: AlertChimeType): void {
  const ctx = getAudioContext();
  if (!ctx) return;

  const now = ctx.currentTime;
  const tone = (freq: number, start: number, dur: number, gainPeak: number) => {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type === 'entry' ? 'triangle' : 'sine';
    osc.frequency.setValueAtTime(freq, now + start);
    gain.gain.setValueAtTime(0.0001, now + start);
    gain.gain.exponentialRampToValueAtTime(gainPeak, now + start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now + start);
    osc.stop(now + start + dur + 0.02);
  };

  if (type === 'entry') {
    // Crisp ascending triad for live trade trigger
    tone(587.33, 0, 0.16, 0.14);
    tone(783.99, 0.11, 0.18, 0.15);
    tone(1046.5, 0.22, 0.28, 0.16);
  } else if (type === 'book') {
    tone(659.25, 0, 0.15, 0.12);
    tone(987.77, 0.12, 0.24, 0.13);
  } else if (type === 'sl') {
    tone(329.63, 0, 0.22, 0.14);
    tone(246.94, 0.16, 0.28, 0.14);
  } else {
    // Single clean chime for new lowest-volume candle signal
    tone(739.99, 0, 0.2, 0.1);
  }
}

let pendingSpeakTimer: number | null = null;

export function speakAlert(text: string, options?: { cancelPending?: boolean }): void {
  if (
    typeof window === 'undefined' ||
    typeof window.speechSynthesis === 'undefined' ||
    typeof SpeechSynthesisUtterance === 'undefined'
  ) {
    return;
  }
  const cleaned = text.trim();
  if (!cleaned) return;
  try {
    const synth = window.speechSynthesis;
    const shouldCancel = options?.cancelPending !== false;

    const doSpeak = () => {
      try {
        const utterance = new SpeechSynthesisUtterance(cleaned);
        utterance.lang = 'en-IN';
        utterance.rate = 1.0;
        utterance.pitch = 1.0;
        utterance.volume = 1.0;
        const voices = synth.getVoices();
        const preferred =
          voices.find((v) => v.lang.toLowerCase() === 'en-in') ||
          voices.find((v) => v.lang.toLowerCase().startsWith('en-')) ||
          null;
        if (preferred) {
          utterance.voice = preferred;
        }
        synth.resume();
        synth.speak(utterance);
      } catch {
        // Restricted iframe or browser speech engine error; ignore silently
      }
    };

    if (shouldCancel) {
      if (pendingSpeakTimer !== null) {
        window.clearTimeout(pendingSpeakTimer);
        pendingSpeakTimer = null;
      }
      synth.cancel();
      // Chromium can silently drop an utterance spoken synchronously right after cancel()
      pendingSpeakTimer = window.setTimeout(() => {
        pendingSpeakTimer = null;
        doSpeak();
      }, 60);
    } else {
      doSpeak();
    }
  } catch {
    // Restricted iframe or browser speech engine error; ignore silently
  }
}

export async function requestBrowserNotificationPermission(): Promise<'granted' | 'denied' | 'unsupported'> {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') {
    return 'unsupported';
  }
  try {
    const result = await Notification.requestPermission();
    return result === 'granted' ? 'granted' : 'denied';
  } catch {
    return 'unsupported';
  }
}

export function showBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || typeof Notification === 'undefined') return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: title,
    });
  } catch {
    // Restricted iframe context; ignore silently
  }
}
