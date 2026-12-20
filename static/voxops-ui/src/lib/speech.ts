import type {
  GeminiVoiceOption,
  SpeechRecognitionConstructor,
  SpeechRecognitionLike,
} from '../types';

/**
 * Curated Google AI Studio native Gemini TTS voices (Studio-quality natural human speech).
 */
export const GEMINI_VOICE_OPTIONS: GeminiVoiceOption[] = [
  { id: 'Kore', label: 'Kore — Crisp & Calm', tone: 'Firm, natural operations assistant' },
  { id: 'Aoede', label: 'Aoede — Warm & Natural', tone: 'Warm conversational female' },
  { id: 'Zephyr', label: 'Zephyr — Bright & Clear', tone: 'Upbeat clear female' },
  { id: 'Puck', label: 'Puck — Friendly & Upbeat', tone: 'Natural conversational male' },
  { id: 'Charon', label: 'Charon — Steady & Grounded', tone: 'Informative calm male' },
  { id: 'Fenrir', label: 'Fenrir — Confident & Direct', tone: 'Energetic field-ready male' },
];

/**
 * Preferred browser fallback Neural / Natural FEMALE speech synthesis voices for VoxOps AI Assistant,
 * ensuring a consistent female persona across Local AI (Zoey), Browser Neural, and Gemini (Kore).
 */
const PREFERRED_VOICE_PATTERNS: RegExp[] = [
  /microsoft\s+aria\s+online/i,
  /microsoft\s+jenny\s+online/i,
  /microsoft\s+ava\s+online/i,
  /microsoft\s+emma\s+online/i,
  /microsoft\s+sonia\s+online/i,
  /microsoft\s+libby\s+online/i,
  /google\s+us\s+english/i,
  /google\s+uk\s+english\s+female/i,
  /samantha|ava|allison|serena|victoria|karen|zira|hazel|susan/i,
  /microsoft.*online.*natural/i,
  /natural/i,
  /neural/i,
];

const ASSISTANT_MALE_VOICE_EXCLUSION =
  /\b(male|guy|christopher|ryan|david|mark|daniel|alex|george|james|eric|andrew|brian|roger|steffan)\b/i;

/** Default natural speaking rate for browser fallback TTS. */
export const DEFAULT_SPEECH_RATE = 1.03;

/**
 * Expands Jira duration shorthand (`45m`, `1h 30m`, `2h`) into natural spoken words
 * (`45 minutes`, `1 hour 30 minutes`, `2 hours`) so TTS engines never say "meters".
 */
export function formatTextForSpeech(text: string): string {
  return (text || '')
    .trim()
    .replace(
      /(^|[\s(+])(\d+)\s*h\s+(\d+)\s*m\b/g,
      (_, prefix: string, hrs: string, mins: string) =>
        `${prefix}${hrs} ${Number(hrs) === 1 ? 'hour' : 'hours'} ${mins} ${Number(mins) === 1 ? 'minute' : 'minutes'}`
    )
    .replace(
      /(^|[\s(+])(\d+)h\b/g,
      (_, prefix: string, hrs: string) => `${prefix}${hrs} ${Number(hrs) === 1 ? 'hour' : 'hours'}`
    )
    .replace(
      /(^|[\s(+])(\d+)m\b/g,
      (_, prefix: string, mins: string) =>
        `${prefix}${mins} ${Number(mins) === 1 ? 'minute' : 'minutes'}`
    );
}

/**
 * Preferred Male English voices for the simulated Technician ("You") voice
 * in 2-Voice 'Speak & Run' Demo Mode, ensuring clear separation from VoxOps AI.
 */
const MALE_TECHNICIAN_VOICE_PATTERNS: RegExp[] = [
  /microsoft\s+guy\s+online/i,
  /microsoft\s+christopher\s+online/i,
  /microsoft\s+ryan\s+online/i,
  /google\s+uk\s+english\s+male/i,
  /\balex\b/i,
  /\bdaniel\b/i,
  /\b(male|guy|david|mark|daniel|george|james|ryan|christopher|eric|andrew|brian)\b/i,
];

// Singleton Web Audio API context & active playback handles for CSP-safe Gemini + Local AI playback.
let sharedAudioContext: AudioContext | null = null;
let activeAudioSource: AudioBufferSourceNode | null = null;
let activeScheduledSources = new Set<AudioBufferSourceNode>();
let activeStreamCanceller: (() => void) | null = null;
let activeAudioResolve: (() => void) | null = null;
let activeSpeechCancel: (() => void) | null = null;
let playbackGeneration = 0;

export function getOrCreateAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxCtor) {
    return null;
  }
  if (!sharedAudioContext || sharedAudioContext.state === 'closed') {
    sharedAudioContext = new AudioCtxCtor();
  }
  return sharedAudioContext;
}

/**
 * Unlocks / resumes the Web Audio API AudioContext synchronously inside a user gesture
 * (click / submit) so async Gemini TTS audio plays reliably inside Jira's Custom UI iframe.
 */
export function unlockAudioContext(): void {
  const ctx = getOrCreateAudioContext();
  if (ctx && ctx.state === 'suspended') {
    void ctx.resume().catch(() => {
      // Ignore resume errors outside gesture contexts; playGeminiAudio will retry resume.
    });
  }
}

/**
 * Decodes a base64 audio string into raw bytes.
 */
function base64ToUint8Array(base64: string): Uint8Array {
  const binary = window.atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

/**
 * Decodes raw little-endian 16-bit signed linear PCM (e.g., `audio/L16;codec=pcm;rate=24000`)
 * directly into a Web Audio `AudioBuffer` with zero external libraries and zero CSP issues.
 */
function decodeLinear16Pcm(
  ctx: AudioContext,
  bytes: Uint8Array,
  mimeType: string
): AudioBuffer {
  const rateMatch = mimeType.match(/rate=(\d+)/i);
  const sampleRate = rateMatch ? Number(rateMatch[1]) || 24000 : 24000;
  const sampleCount = Math.floor(bytes.byteLength / 2);

  const audioBuffer = ctx.createBuffer(1, Math.max(1, sampleCount), sampleRate);
  const channelData = audioBuffer.getChannelData(0);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  for (let i = 0; i < sampleCount; i += 1) {
    channelData[i] = view.getInt16(i * 2, true) / 32768;
  }

  return audioBuffer;
}

/**
 * Plays base64 audio returned by Google AI Studio Gemini TTS (either raw 24kHz PCM `audio/L16`
 * or containerized `audio/wav` / `audio/mp3`) through Web Audio API (`AudioContext`).
 * Runs entirely in memory — zero `blob:` / `data:` CSP `media-src` restrictions inside Forge!
 */
export async function playGeminiAudio(
  audioBase64: string,
  mimeType = 'audio/L16;codec=pcm;rate=24000',
  options: {
    onStart?: () => void;
    onEnd?: () => void;
  } = {}
): Promise<boolean> {
  const ctx = getOrCreateAudioContext();
  if (!ctx || !audioBase64) {
    return false;
  }

  stopSpeaking();
  const myGeneration = playbackGeneration;

  try {
    if (ctx.state === 'suspended') {
      await ctx.resume();
    }

    const bytes = base64ToUint8Array(audioBase64);
    const isRawPcm = /pcm|l16/i.test(mimeType);

    let audioBuffer: AudioBuffer;
    if (isRawPcm) {
      audioBuffer = decodeLinear16Pcm(ctx, bytes, mimeType);
    } else {
      // Standard container formats like audio/wav or audio/mpeg
      const arrayBufferCopy = bytes.slice().buffer;
      audioBuffer = await ctx.decodeAudioData(arrayBufferCopy);
    }

    // Abort cleanly if the user interrupted or muted while decoding
    if (myGeneration !== playbackGeneration) {
      options.onEnd?.();
      return true;
    }

    await new Promise<void>((resolve) => {
      const source = ctx.createBufferSource();
      source.buffer = audioBuffer;
      source.connect(ctx.destination);

      let finished = false;
      const finish = () => {
        if (finished) {
          return;
        }
        finished = true;
        if (activeAudioSource === source) {
          activeAudioSource = null;
        }
        if (activeAudioResolve === finish) {
          activeAudioResolve = null;
        }
        options.onEnd?.();
        resolve();
      };

      activeAudioSource = source;
      activeAudioResolve = finish;
      source.onended = finish;

      options.onStart?.();
      source.start(0);
    });

    return true;
  } catch (error) {
    console.warn('VoxOps Web Audio playback error:', error);
    options.onEnd?.();
    return false;
  }
}

/**
 * Streams mono Float32Array PCM chunks (such as Phonon 31M WASM's 80ms frames at 24kHz)
 * directly into the shared Web Audio API `AudioContext` with gapless scheduling,
 * first-chunk timeout guard, and instant barge-in cancellation via `stopSpeaking()`.
 */
export async function playPcmStream(
  stream: AsyncIterable<Float32Array>,
  sampleRate = 24000,
  options: {
    cancelStream?: () => void;
    firstChunkTimeoutMs?: number;
    onStart?: () => void;
    onEnd?: () => void;
  } = {}
): Promise<boolean> {
  const ctx = getOrCreateAudioContext();
  if (!ctx) {
    return false;
  }

  stopSpeaking();
  const myGeneration = playbackGeneration;
  const timeoutMs = options.firstChunkTimeoutMs ?? 4000;

  let finished = false;
  let started = false;
  let streamCompleted = false;
  let producedAudio = false;
  let timedOut = false;

  const iterator = stream[Symbol.asyncIterator]();

  const cancelUpstream = () => {
    try {
      options.cancelStream?.();
    } catch {
      // Ignore cancel errors on already-ended streams
    }
    try {
      void iterator.return?.();
    } catch {
      // Ignore iterator cleanup errors
    }
  };

  activeStreamCanceller = cancelUpstream;

  return new Promise<boolean>((resolve) => {
    const finish = (success: boolean) => {
      if (finished) {
        return;
      }
      finished = true;
      if (activeStreamCanceller === cancelUpstream) {
        activeStreamCanceller = null;
      }
      if (activeAudioResolve === forceCancelFinish) {
        activeAudioResolve = null;
      }
      if (started) {
        options.onEnd?.();
      }
      resolve(success);
    };

    const forceCancelFinish = () => {
      cancelUpstream();
      // Interrupted intentionally (barge-in or mute): return true so caller doesn't trigger fallback speech.
      finish(true);
    };

    activeAudioResolve = forceCancelFinish;

    void (async () => {
      try {
        if (ctx.state === 'suspended') {
          await ctx.resume();
        }

        if (myGeneration !== playbackGeneration) {
          finish(true);
          return;
        }

        let nextStartTime = 0;

        while (true) {
          let nextResult: IteratorResult<Float32Array>;

          if (!producedAudio) {
            // Race the very first PCM chunk against the synthesis timeout guard so we never stall.
            let timerId = 0;
            try {
              nextResult = await Promise.race([
                iterator.next(),
                new Promise<never>((_, reject) => {
                  timerId = window.setTimeout(() => {
                    timedOut = true;
                    reject(new Error(`Local AI synthesis timed out after ${timeoutMs}ms`));
                  }, timeoutMs);
                }),
              ]);
            } finally {
              window.clearTimeout(timerId);
            }
          } else {
            nextResult = await iterator.next();
          }

          if (myGeneration !== playbackGeneration) {
            cancelUpstream();
            finish(true);
            return;
          }

          if (nextResult.done) {
            break;
          }

          const pcm = nextResult.value;
          if (!pcm || pcm.length === 0) {
            continue;
          }

          const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
          buffer.getChannelData(0).set(pcm);

          const source = ctx.createBufferSource();
          source.buffer = buffer;
          source.connect(ctx.destination);

          if (!producedAudio) {
            producedAudio = true;
            started = true;
            nextStartTime = ctx.currentTime + 0.035;
            options.onStart?.();
          } else {
            nextStartTime = Math.max(nextStartTime, ctx.currentTime + 0.01);
          }

          activeScheduledSources.add(source);
          source.onended = () => {
            activeScheduledSources.delete(source);
            if (streamCompleted && activeScheduledSources.size === 0 && !finished) {
              finish(true);
            }
          };

          source.start(nextStartTime);
          nextStartTime += buffer.duration;
        }

        streamCompleted = true;

        if (!producedAudio) {
          finish(false);
          return;
        }

        if (activeScheduledSources.size === 0 && !finished) {
          finish(true);
        }
      } catch (error) {
        cancelUpstream();
        if (myGeneration !== playbackGeneration) {
          finish(true);
          return;
        }
        if (timedOut) {
          console.warn('[VoxOps Local AI] First audio chunk timed out; falling back to Instant Voice.');
        } else {
          console.warn('[VoxOps Local AI] Stream playback error; falling back to Instant Voice:', error);
        }
        finish(false);
      }
    })();
  });
}

/**
 * Checks if browser-native Web Speech Recognition is available.
 */
export function getSpeechRecognitionCtor(): SpeechRecognitionConstructor | null {
  if (typeof window === 'undefined') {
    return null;
  }
  return window.SpeechRecognition || window.webkitSpeechRecognition || null;
}

/**
 * Creates a configured single-utterance Web Speech Recognition instance with live interim results.
 */
export function createSpeechRecognizer(): SpeechRecognitionLike | null {
  const Ctor = getSpeechRecognitionCtor();
  if (!Ctor) {
    return null;
  }
  const recognizer = new Ctor();
  recognizer.lang = 'en-US';
  recognizer.interimResults = true;
  recognizer.continuous = false;
  recognizer.maxAlternatives = 1;
  return recognizer;
}

/**
 * Scores available browser SpeechSynthesis voices so Neural / Natural English voices bubble up.
 */
function scoreVoice(voice: SpeechSynthesisVoice): number {
  const name = voice.name || '';
  const lang = (voice.lang || '').toLowerCase();

  if (!lang.startsWith('en')) {
    return -100;
  }

  let score = lang === 'en-us' ? 20 : 10;

  // Keep VoxOps AI Assistant consistently female by demoting explicitly male system voices
  if (ASSISTANT_MALE_VOICE_EXCLUSION.test(name)) {
    score -= 90;
  }

  for (let i = 0; i < PREFERRED_VOICE_PATTERNS.length; i += 1) {
    if (PREFERRED_VOICE_PATTERNS[i].test(name)) {
      score += 220 - i * 14;
      break;
    }
  }

  if (!voice.localService) {
    score += 12;
  }

  return score;
}

/**
 * Returns English browser voices sorted from most natural/neural to standard fallback.
 */
export function getSortedEnglishVoices(): SpeechSynthesisVoice[] {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return [];
  }
  const voices = window.speechSynthesis.getVoices();
  return voices
    .filter((v) => (v.lang || '').toLowerCase().startsWith('en'))
    .sort((a, b) => scoreVoice(b) - scoreVoice(a));
}

/**
 * Selects the highest-ranked browser Neural/Natural voice (or matches a user-selected voice URI).
 */
export function selectPreferredVoice(preferredVoiceUri?: string): SpeechSynthesisVoice | null {
  const sorted = getSortedEnglishVoices();
  if (sorted.length === 0) {
    return null;
  }
  if (preferredVoiceUri) {
    const manual = sorted.find((v) => v.voiceURI === preferredVoiceUri);
    if (manual) {
      return manual;
    }
  }
  return sorted[0];
}

/**
 * Immediately stops ALL active audio playback — Phonon Local AI streams,
 * Gemini Studio Web Audio buffers, and browser `window.speechSynthesis` utterances
 * (for instant barge-in or mute).
 */
export function stopSpeaking(): void {
  playbackGeneration += 1;

  if (activeStreamCanceller) {
    const cancelFn = activeStreamCanceller;
    activeStreamCanceller = null;
    try {
      cancelFn();
    } catch {
      // Ignore upstream cancel errors
    }
  }

  if (activeAudioSource) {
    try {
      activeAudioSource.onended = null;
      activeAudioSource.stop();
      activeAudioSource.disconnect();
    } catch {
      // Ignore already-stopped source errors
    }
    activeAudioSource = null;
  }

  if (activeScheduledSources.size > 0) {
    for (const source of activeScheduledSources) {
      try {
        source.onended = null;
        source.stop();
        source.disconnect();
      } catch {
        // Ignore already-stopped scheduled chunk errors
      }
    }
    activeScheduledSources.clear();
  }

  if (activeAudioResolve) {
    const resolveFn = activeAudioResolve;
    activeAudioResolve = null;
    resolveFn();
  }

  if (activeSpeechCancel) {
    const cancelSpeechFn = activeSpeechCancel;
    activeSpeechCancel = null;
    cancelSpeechFn();
  }

  if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
    window.speechSynthesis.cancel();
  }
}

/**
 * Selects a clearly distinct Male English voice for the simulated Technician ("You")
 * in 2-Voice 'Speak & Run' mode, with pitch-shifted fallback when no male voice is installed.
 */
export function selectTechnicianMaleVoice(): {
  voice: SpeechSynthesisVoice | null;
  isExplicitMale: boolean;
} {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) {
    return { voice: null, isExplicitMale: false };
  }

  const englishVoices = window.speechSynthesis
    .getVoices()
    .filter((v) => (v.lang || '').toLowerCase().startsWith('en'));

  for (const pattern of MALE_TECHNICIAN_VOICE_PATTERNS) {
    const matched = englishVoices.find(
      (v) =>
        pattern.test(v.name || '') &&
        !/\b(female|aria|jenny|zira|samantha|ava|allison|serena|sonia|libby)\b/i.test(v.name || '')
    );
    if (matched) {
      return { voice: matched, isExplicitMale: true };
    }
  }

  return { voice: selectPreferredVoice(), isExplicitMale: false };
}

/**
 * Speaks a command aloud using the distinct Male Technician voice for 2-Voice 'Speak & Run'
 * simulation. Includes a strict safety timeout guard (`Math.max(4000, wordCount * 650)`)
 * and instant cancellation support via `stopSpeaking()`.
 */
export function speakAsTechnician(
  text: string,
  options: {
    onStart?: () => void;
    onEnd?: () => void;
  } = {}
): Promise<{ completed: boolean; voiceName: string }> {
  return new Promise((resolve) => {
    const cleanText = formatTextForSpeech(text);
    if (!cleanText || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      options.onEnd?.();
      resolve({ completed: true, voiceName: 'Simulated Voice' });
      return;
    }

    stopSpeaking();
    const synth = window.speechSynthesis;
    const { voice, isExplicitMale } = selectTechnicianMaleVoice();
    const voiceLabel = voice?.name || 'Technician Voice';

    const utterance = new SpeechSynthesisUtterance(cleanText);
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    } else {
      utterance.lang = 'en-US';
    }

    // Distinct masculine vocal register vs. VoxOps AI's assistant voice
    utterance.rate = 1.04;
    utterance.pitch = isExplicitMale ? 0.96 : 0.88;
    utterance.volume = 1.0;

    let finished = false;
    const finalize = (completed: boolean) => {
      if (finished) {
        return;
      }
      finished = true;
      window.clearTimeout(safetyTimer);
      if (activeSpeechCancel === handleCancel) {
        activeSpeechCancel = null;
      }
      options.onEnd?.();
      resolve({ completed, voiceName: voiceLabel });
    };

    const handleCancel = () => finalize(false);
    activeSpeechCancel = handleCancel;

    const wordCount = cleanText.split(/\s+/).filter(Boolean).length;
    const safetyMs = Math.max(4000, wordCount * 650);
    const safetyTimer = window.setTimeout(() => finalize(true), safetyMs);

    utterance.onstart = () => {
      options.onStart?.();
    };
    utterance.onend = () => finalize(true);
    utterance.onerror = () => finalize(true);

    try {
      synth.speak(utterance);
    } catch {
      finalize(true);
    }
  });
}

/**
 * Browser fallback TTS using the best available Neural/Natural system voice at `rate = 1.03`.
 */
export function speakNaturally(
  text: string,
  options: {
    voiceURI?: string;
    rate?: number;
    onStart?: () => void;
    onEnd?: () => void;
  } = {}
): Promise<void> {
  return new Promise((resolve) => {
    const cleanText = formatTextForSpeech(text);
    if (!cleanText || typeof window === 'undefined' || !('speechSynthesis' in window)) {
      options.onEnd?.();
      resolve();
      return;
    }

    stopSpeaking();
    const synth = window.speechSynthesis;

    const utterance = new SpeechSynthesisUtterance(cleanText);
    const chosenVoice = selectPreferredVoice(options.voiceURI);
    if (chosenVoice) {
      utterance.voice = chosenVoice;
      utterance.lang = chosenVoice.lang;
    } else {
      utterance.lang = 'en-US';
    }

    utterance.rate = options.rate ?? DEFAULT_SPEECH_RATE;
    utterance.pitch = 1.0;
    utterance.volume = 1.0;

    let finished = false;
    const finalize = () => {
      if (finished) {
        return;
      }
      finished = true;
      window.clearTimeout(safetyTimer);
      options.onEnd?.();
      resolve();
    };

    const estimatedMs = Math.max(8000, cleanText.length * 110);
    const safetyTimer = window.setTimeout(finalize, estimatedMs);

    utterance.onstart = () => {
      options.onStart?.();
    };
    utterance.onend = finalize;
    utterance.onerror = finalize;

    try {
      synth.speak(utterance);
    } catch {
      finalize();
    }
  });
}

/**
 * Maps browser SpeechRecognition error codes to clear, actionable operator guidance.
 */
export function describeSpeechError(errorCode: string): string {
  switch (errorCode) {
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Microphone access was blocked by the browser. Allow mic access or type a command below.';
    case 'audio-capture':
      return 'No microphone was detected on this device. Use the text command bar below to test VoxOps.';
    case 'no-speech':
      return 'No speech detected. Tap the Voice Orb and speak clearly.';
    case 'network':
      return 'Browser speech service hit a network hiccup. Try again or use the text command bar below.';
    case 'aborted':
      return '';
    default:
      return `Voice capture paused (${errorCode}). Tap the orb again or use the text input below.`;
  }
}
