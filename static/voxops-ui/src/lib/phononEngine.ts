import type { LoadProgress, PhononTTS } from 'phonon-tts';
import type { LocalAiState } from '../types';
import type { DirectPhononHandle } from './phononDirect';
import { formatTextForSpeech, playPcmStream } from './speech';

type StateListener = (state: LocalAiState) => void;

type ActivePhononBackend =
  | {
      readonly sampleRate: number;
      readonly device: 'webgpu' | 'cpu';
      stream(text: string, options?: { voice?: string; signal?: AbortSignal }): {
        readonly sampleRate: number;
        readonly done: Promise<unknown>;
        cancel(): void;
        [Symbol.asyncIterator](): AsyncIterator<Float32Array>;
      };
      dispose(): void;
    }
  | PhononTTS
  | DirectPhononHandle;

const ASSISTANT_FEMALE_VOICE_URL =
  'https://huggingface.co/gradium/phonon-voices/resolve/main/voices/NbpkqMVS3CJeq2j8.safetensors';
const TECHNICIAN_MALE_VOICE_URL =
  'https://huggingface.co/gradium/phonon-voices/resolve/main/voices/LMDIYE0Oa377Qh6Z.safetensors';

// Generous background warmup health-check timeout (runs silently while 0ms Instant Voice serves requests)
const HEALTH_CHECK_TIMEOUT_MS = 12000;
const DEFAULT_SYNTHESIS_TIMEOUT_MS = 5000;

let ttsInstance: ActivePhononBackend | null = null;
let assistantVoiceName: string | undefined = undefined;
let technicianMaleVoiceName: string | undefined = undefined;
let hasDistinctMaleVoice = false;
let currentState: LocalAiState = { status: 'idle', progress: 0 };
let preloadStarted = false;
let preloadPromise: Promise<boolean> | null = null;
let loggedUnavailableOnce = false;
const listeners = new Set<StateListener>();

function emitState(next: LocalAiState): void {
  currentState = next;
  for (const listener of listeners) {
    try {
      listener(currentState);
    } catch {
      // Ignore listener errors so engine state never crashes subscribers
    }
  }
}

function warnUnavailableOnce(reason: string, error?: unknown): void {
  if (loggedUnavailableOnce) {
    return;
  }
  loggedUnavailableOnce = true;
  if (error !== undefined) {
    console.warn(`[VoxOps Local AI] ${reason}`, error);
  } else {
    console.warn(`[VoxOps Local AI] ${reason}`);
  }
}

function markUnavailable(reason: string, error?: unknown): void {
  if (ttsInstance) {
    try {
      ttsInstance.dispose();
    } catch {
      // Ignore disposal errors
    }
    ttsInstance = null;
  }
  warnUnavailableOnce(reason, error);
  emitState({
    status: 'unavailable',
    progress: 0,
    errorReason: reason,
  });
}

/**
 * Returns the latest Phonon 31M Local AI readiness snapshot.
 */
export function getLocalAiState(): LocalAiState {
  return currentState;
}

/**
 * Subscribes to Local AI status/progress transitions and returns an unsubscribe callback.
 */
export function subscribeLocalAiState(listener: StateListener): () => void {
  listeners.add(listener);
  listener(currentState);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Runs a fast, silent 1-frame health check against the loaded Phonon engine
 * so we only auto-promote to Priority 1 after verifying real PCM synthesis works.
 */
async function verifyPhononHealth(tts: ActivePhononBackend): Promise<boolean> {
  if (!tts || !Number.isFinite(tts.sampleRate) || tts.sampleRate <= 0) {
    return false;
  }

  const abortController = new AbortController();
  const stream = tts.stream('Ready.', { signal: abortController.signal });
  const iterator = stream[Symbol.asyncIterator]();
  let timerId = 0;

  try {
    const first = await Promise.race([
      iterator.next(),
      new Promise<never>((_, reject) => {
        timerId = window.setTimeout(() => {
          reject(new Error(`Local AI health check timed out after ${HEALTH_CHECK_TIMEOUT_MS}ms`));
        }, HEALTH_CHECK_TIMEOUT_MS);
      }),
    ]);

    return Boolean(!first.done && first.value instanceof Float32Array && first.value.length > 0);
  } finally {
    window.clearTimeout(timerId);
    try {
      abortController.abort();
      stream.cancel();
      void iterator.return?.();
      await stream.done.catch(() => {});
    } catch {
      // Ignore cleanup errors after cancelling health check
    }
  }
}

/**
 * Dual-Mode Phonon 31M Preloader:
 *   1. Tries standard Dedicated Worker engine (`PhononTTS.load`, supports WebGPU + CPU).
 *   2. If Forge Custom UI's CDN blocks Worker CSP / Worker fetch / Worker WASM,
 *      automatically falls back to the official `phonon-tts/raw` single-threaded WASM engine
 *      directly inside `index.html`'s execution context (where manifest unsafe-eval + HF egress apply).
 */
async function runPreload(): Promise<boolean> {
  if (ttsInstance && currentState.status === 'ready') {
    return true;
  }
  if (currentState.status === 'unavailable') {
    return false;
  }

  if (typeof window === 'undefined' || typeof WebAssembly === 'undefined') {
    markUnavailable('WebAssembly is unavailable in this browser; using Instant Voice.');
    return false;
  }

  emitState({ status: 'loading', progress: 2 });

  let workerFailureReason = '';

  // Attempt 1: Standard Web Worker path (WebGPU or CPU worker)
  if (typeof Worker !== 'undefined') {
    let workerTts: PhononTTS | null = null;
    try {
      const mod = await import('phonon-tts');
      if (mod && typeof mod.PhononTTS?.load === 'function') {
        let highestProgress = 4;
        const handleProgress = (info: LoadProgress) => {
          if (currentState.status !== 'loading') {
            return;
          }
          let pct = highestProgress;
          if (info.cached) {
            pct = info.file === 'weights' ? 92 : Math.max(highestProgress, 18);
          } else if (info.total && info.total > 0) {
            const ratio = Math.min(1, Math.max(0, info.loaded / info.total));
            if (info.file === 'weights') {
              pct = Math.round(12 + ratio * 80);
            } else if (info.file === 'tokenizer' || info.file === 'config') {
              pct = Math.max(highestProgress, Math.round(5 + ratio * 7));
            } else {
              pct = Math.max(highestProgress, Math.round(92 + ratio * 5));
            }
          }

          const clamped = Math.min(97, Math.max(highestProgress, pct));
          if (clamped !== highestProgress) {
            highestProgress = clamped;
            emitState({ status: 'loading', progress: clamped });
          }
        };

        workerTts = await mod.PhononTTS.load({
          lang: 'en',
          quant: 'q8',
          device: 'auto',
          cache: true,
          onProgress: handleProgress,
        });

        // Register official US English Female ("Zoey") & Male ("Easton") voices for 2-voice separation
        try {
          await workerTts.addVoice('zoey', ASSISTANT_FEMALE_VOICE_URL);
          assistantVoiceName = 'zoey';
        } catch {
          assistantVoiceName = undefined;
        }
        try {
          await workerTts.addVoice('easton', TECHNICIAN_MALE_VOICE_URL);
          technicianMaleVoiceName = 'easton';
          hasDistinctMaleVoice = true;
        } catch {
          technicianMaleVoiceName = undefined;
          hasDistinctMaleVoice = false;
        }

        emitState({ status: 'loading', progress: 98, device: workerTts.device });

        const healthy = await verifyPhononHealth(workerTts);
        if (healthy) {
          ttsInstance = workerTts;
          emitState({
            status: 'ready',
            progress: 100,
            device: workerTts.device,
          });
          return true;
        }

        workerFailureReason = 'Worker engine failed health check';
        try {
          workerTts.dispose();
        } catch {
          // Ignore disposal errors
        }
      }
    } catch (error) {
      workerFailureReason = error instanceof Error ? error.message : String(error);
      try {
        workerTts?.dispose();
      } catch {
        // Ignore disposal errors
      }
    }
  } else {
    workerFailureReason = 'Web Workers unavailable';
  }

  // Attempt 2: Forge-Safe Direct Main-Thread WASM (`phonon-tts/raw`) inside document CSP context
  let directTts: DirectPhononHandle | null = null;
  assistantVoiceName = 'assistant';
  technicianMaleVoiceName = undefined;
  hasDistinctMaleVoice = false;
  try {
    emitState({ status: 'loading', progress: 4 });
    const { loadDirectMainThreadPhonon } = await import('./phononDirect');
    directTts = await loadDirectMainThreadPhonon((pct) => {
      if (currentState.status === 'loading') {
        emitState({ status: 'loading', progress: Math.min(97, pct), device: 'cpu' });
      }
    });

    emitState({ status: 'loading', progress: 98, device: 'cpu' });
    const healthy = await verifyPhononHealth(directTts);
    if (!healthy) {
      try {
        directTts.dispose();
      } catch {
        // Ignore disposal errors
      }
      markUnavailable(
        `Worker (${workerFailureReason || 'failed'}) & Direct WASM health check failed; using Instant Voice.`
      );
      return false;
    }

    ttsInstance = directTts;
    hasDistinctMaleVoice = directTts.hasMaleVoice;
    technicianMaleVoiceName = directTts.hasMaleVoice ? 'technician' : undefined;
    emitState({
      status: 'ready',
      progress: 100,
      device: 'cpu',
    });
    return true;
  } catch (directError) {
    try {
      directTts?.dispose();
    } catch {
      // Ignore disposal errors
    }
    const directMsg = directError instanceof Error ? directError.message : String(directError);
    markUnavailable(
      `Worker: ${workerFailureReason || 'failed'} | Direct WASM: ${directMsg}`,
      directError
    );
    return false;
  }
}

/**
 * Schedules non-blocking background initialization of Phonon 31M after initial UI hydration
 * (~1500ms delay + requestIdleCallback when available). Idempotent across StrictMode remounts.
 */
export function scheduleLocalAiPreload(delayMs = 1500): () => void {
  if (preloadStarted || currentState.status === 'ready' || currentState.status === 'unavailable') {
    return () => {};
  }

  let cancelled = false;
  let idleHandle: number | null = null;

  const begin = () => {
    if (cancelled || preloadStarted) {
      return;
    }
    preloadStarted = true;
    preloadPromise = runPreload();
  };

  const timerId = window.setTimeout(() => {
    if (cancelled || preloadStarted) {
      return;
    }
    const winWithIdle = window as unknown as {
      requestIdleCallback?: (cb: () => void, opts?: { timeout: number }) => number;
      cancelIdleCallback?: (id: number) => void;
    };
    if (typeof winWithIdle.requestIdleCallback === 'function') {
      idleHandle = winWithIdle.requestIdleCallback(begin, { timeout: 1000 });
    } else {
      begin();
    }
  }, delayMs);

  return () => {
    cancelled = true;
    window.clearTimeout(timerId);
    if (idleHandle !== null) {
      const winWithIdle = window as unknown as { cancelIdleCallback?: (id: number) => void };
      winWithIdle.cancelIdleCallback?.(idleHandle);
    }
  };
}

/**
 * Triggers immediate preload if the user clicks "Local AI" before the initial defer timer fires.
 */
export function ensureLocalAiPreload(): Promise<boolean> {
  if (preloadPromise) {
    return preloadPromise;
  }
  preloadStarted = true;
  preloadPromise = runPreload();
  return preloadPromise;
}

/**
 * Synthesizes and streams speech via Phonon 31M WASM directly through the shared Web Audio
 * API `AudioContext` with a strict first-chunk timeout guard and zero-crash fallback signaling.
 * Returns `true` if played (or intentionally interrupted), `false` if caller should fall back.
 */
export async function speakWithPhonon(
  text: string,
  options: {
    role?: 'assistant' | 'technician';
    onStart?: () => void;
    onEnd?: () => void;
    timeoutMs?: number;
  } = {}
): Promise<boolean> {
  const cleanText = formatTextForSpeech(text);
  if (!cleanText || !ttsInstance || currentState.status !== 'ready') {
    return false;
  }

  const isTechnician = options.role === 'technician';
  // Never speak Technician lines in the female assistant voice; let caller fall back to Male Browser voice
  if (isTechnician && (!hasDistinctMaleVoice || !technicianMaleVoiceName)) {
    return false;
  }

  const chosenVoice = isTechnician ? technicianMaleVoiceName : assistantVoiceName;
  const abortController = new AbortController();

  try {
    const stream = ttsInstance.stream(
      cleanText,
      chosenVoice
        ? { voice: chosenVoice, signal: abortController.signal }
        : { signal: abortController.signal }
    );
    const sampleRate = stream.sampleRate || ttsInstance.sampleRate || 24000;

    const played = await playPcmStream(stream, sampleRate, {
      firstChunkTimeoutMs: options.timeoutMs ?? DEFAULT_SYNTHESIS_TIMEOUT_MS,
      cancelStream: () => {
        abortController.abort();
        stream.cancel();
      },
      onStart: options.onStart,
      onEnd: options.onEnd,
    });

    // Ensure the stream settles cleanly without leaving unhandled rejections
    void stream.done.catch(() => {});
    return played;
  } catch (error) {
    abortController.abort();
    const msg = error instanceof Error ? error.message : String(error);
    if (/disposed|worker failed/i.test(msg)) {
      markUnavailable(`Phonon engine terminated unexpectedly (${msg}); using Instant Voice.`, error);
    } else {
      console.warn('[VoxOps Local AI] Synthesis error; falling back to Instant Voice:', error);
    }
    return false;
  }
}
