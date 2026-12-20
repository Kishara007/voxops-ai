import type { Model } from 'phonon-tts/raw';
import wasmRelaxedUrl from 'phonon-tts/wasm/phonon_tts_bg.wasm?url';
import wasmSimdUrl from 'phonon-tts/wasm/phonon_tts_simd_bg.wasm?url';

const CACHE_NAME = 'phonon-tts-v1';
const PINNED_BASE_URL =
  'https://huggingface.co/gradium/phonon-31m-en/resolve/92741c5b07d085ff840e26fea8ce43110b87852f';
// Official Gradium US English Female ("Zoey") & Male ("Easton") voices for 2-Voice separation
export const PHONON_ASSISTANT_FEMALE_VOICE_URL =
  'https://huggingface.co/gradium/phonon-voices/resolve/main/voices/NbpkqMVS3CJeq2j8.safetensors';
export const PHONON_TECHNICIAN_MALE_VOICE_URL =
  'https://huggingface.co/gradium/phonon-voices/resolve/main/voices/LMDIYE0Oa377Qh6Z.safetensors';
const DEFAULT_SEED = 4242424242424242n;

// Exact 42-byte WebAssembly Relaxed SIMD probe from phonon-tts/simd.js
const RELAXED_SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 61, 1, 59, 0, 253, 12,
  0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
  0, 0, 0, 0, 253, 12, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 253, 133, 2, 11,
]);

function hasRelaxedSimd(): boolean {
  try {
    return WebAssembly.validate(RELAXED_SIMD_PROBE);
  } catch {
    return false;
  }
}

// Fast macrotask yield without setTimeout's 4ms clamp so the main UI stays responsive between frames
const yieldChannel = typeof MessageChannel !== 'undefined' ? new MessageChannel() : null;
const yieldQueue: Array<() => void> = [];
if (yieldChannel) {
  yieldChannel.port1.onmessage = () => {
    const next = yieldQueue.shift();
    next?.();
  };
}

function yieldToMainThread(): Promise<void> {
  if (!yieldChannel) {
    return new Promise((resolve) => window.setTimeout(resolve, 0));
  }
  return new Promise((resolve) => {
    yieldQueue.push(resolve);
    yieldChannel.port2.postMessage(null);
  });
}

async function openModelCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined') {
    return null;
  }
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}

async function fetchCachedBytes(
  url: string,
  onProgress?: (loaded: number, total: number | null, cached: boolean) => void
): Promise<Uint8Array> {
  const store = await openModelCache();
  if (store) {
    const hit = await store.match(url).catch(() => undefined);
    if (hit) {
      const bytes = new Uint8Array(await hit.arrayBuffer());
      onProgress?.(bytes.length, bytes.length, true);
      return bytes;
    }
  }

  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} fetching ${url}`);
  }

  const storePromise = store
    ? store.put(url, response.clone()).catch(() => {
        // Ignore storage quota issues; model still works for this session
      })
    : null;

  const contentLength = Number(response.headers.get('content-length'));
  const total = Number.isFinite(contentLength) && contentLength > 0 ? contentLength : null;

  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    onProgress?.(bytes.length, bytes.length, false);
    await storePromise;
    return bytes;
  }

  const reader = response.body.getReader();
  let buffer = new Uint8Array(total ?? 1 << 20);
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) {
      break;
    }
    if (loaded + value.length > buffer.length) {
      const grown = new Uint8Array(Math.max(buffer.length * 2, loaded + value.length));
      grown.set(buffer.subarray(0, loaded));
      buffer = grown;
    }
    buffer.set(value, loaded);
    loaded += value.length;
    onProgress?.(loaded, total, false);
  }

  await storePromise;
  return loaded === buffer.length ? buffer : buffer.slice(0, loaded);
}

export interface DirectPhononHandle {
  readonly sampleRate: number;
  readonly device: 'cpu';
  readonly hasMaleVoice: boolean;
  stream(text: string, options?: { voice?: string; signal?: AbortSignal }): {
    readonly sampleRate: number;
    readonly done: Promise<void>;
    cancel(): void;
    [Symbol.asyncIterator](): AsyncIterator<Float32Array>;
  };
  dispose(): void;
}

/**
 * Loads Phonon 31M directly in the main document context using the official `phonon-tts/raw`
 * single-threaded WASM module. This bypasses Atlassian Forge CDN's Dedicated Web Worker CSP
 * restrictions because `index.html` carries our manifest's `'unsafe-eval'` and Hugging Face
 * `connect-src` directives while yielding between every 80ms frame so UI stays smooth.
 */
export async function loadDirectMainThreadPhonon(
  onProgress?: (pct: number) => void
): Promise<DirectPhononHandle> {
  onProgress?.(4);
  const wasm = await import('phonon-tts/raw');

  // Initialize WASM directly in the document context where manifest unsafe-eval is active
  const chosenWasmUrl = hasRelaxedSimd() ? wasmRelaxedUrl : wasmSimdUrl;
  await wasm.default({ module_or_path: chosenWasmUrl });
  onProgress?.(10);

  // Download (or read from Cache API) model files + Zoey (Female) & Easton (Male) voices in parallel
  const [config, tokenizer, assistantVoice, technicianMaleVoice, weights] = await Promise.all([
    fetchCachedBytes(`${PINNED_BASE_URL}/config.json`),
    fetchCachedBytes(`${PINNED_BASE_URL}/tokenizer.json`),
    fetchCachedBytes(PHONON_ASSISTANT_FEMALE_VOICE_URL).catch(() =>
      fetchCachedBytes(`${PINNED_BASE_URL}/default-voice.safetensors`)
    ),
    fetchCachedBytes(PHONON_TECHNICIAN_MALE_VOICE_URL).catch(() => null),
    fetchCachedBytes(`${PINNED_BASE_URL}/model.q8.gguf`, (loaded, total, cached) => {
      if (cached) {
        onProgress?.(92);
      } else if (total && total > 0) {
        onProgress?.(Math.min(92, Math.round(12 + (loaded / total) * 80)));
      }
    }),
  ]);

  onProgress?.(94);
  await yieldToMainThread();

  const model: Model = await wasm.Model.load(
    weights,
    tokenizer,
    config,
    'q8',
    'en',
    undefined,
    undefined,
    'cpu'
  );

  const femaleVoiceIndex = model.add_voice(assistantVoice);
  await model.flush();

  let maleVoiceIndex: number | null = null;
  if (technicianMaleVoice) {
    try {
      maleVoiceIndex = model.add_voice(technicianMaleVoice);
      await model.flush();
    } catch {
      maleVoiceIndex = null;
    }
  }

  const sampleRate = model.sample_rate() || 24000;
  let disposed = false;
  // Serialize generation calls so RefCell borrows in wasm-bindgen never overlap
  let queue: Promise<void> = Promise.resolve();

  return {
    sampleRate,
    device: 'cpu',
    hasMaleVoice: maleVoiceIndex !== null,
    stream(text: string, options?: { voice?: string; signal?: AbortSignal }) {
      const requestedVoice = (options?.voice || '').toLowerCase();
      const chosenVoiceIndex =
        (requestedVoice === 'technician' || requestedVoice === 'easton') && maleVoiceIndex !== null
          ? maleVoiceIndex
          : femaleVoiceIndex;

      let cancelled = Boolean(options?.signal?.aborted);
      let resolveDone!: () => void;
      const done = new Promise<void>((resolve) => {
        resolveDone = resolve;
      });

      const cancel = () => {
        if (cancelled) {
          return;
        }
        cancelled = true;
        if (!disposed) {
          try {
            model.stop_generation();
          } catch {
            // Ignore stop errors if generation already finished
          }
        }
      };

      const onAbort = () => cancel();
      options?.signal?.addEventListener('abort', onAbort, { once: true });

      const iterator = (async function* (): AsyncGenerator<Float32Array, void, unknown> {
        let releaseTurn!: () => void;
        const prevTurn = queue;
        queue = new Promise<void>((resolve) => {
          releaseTurn = resolve;
        });

        try {
          await prevTurn;
          if (disposed || cancelled) {
            return;
          }

          model.start_generation(chosenVoiceIndex, text, 0.3, DEFAULT_SEED);

          while (!disposed && !cancelled) {
            const tokens = model.next_chunk();
            if (tokens === undefined) {
              break;
            }
            await yieldToMainThread();

            while (!disposed && !cancelled) {
              const rawFrame = await model.generation_step();
              if (rawFrame === undefined || rawFrame === null) {
                break;
              }
              const pcm =
                rawFrame instanceof Float32Array ? rawFrame : new Float32Array(rawFrame);
              if (pcm.length > 0 && !cancelled) {
                yield pcm;
              }
              await yieldToMainThread();
            }
          }
        } finally {
          options?.signal?.removeEventListener('abort', onAbort);
          if (!disposed && cancelled) {
            try {
              model.stop_generation();
            } catch {
              // Ignore cleanup errors
            }
          }
          releaseTurn();
          resolveDone();
        }
      })();

      return {
        sampleRate,
        done,
        cancel,
        [Symbol.asyncIterator]() {
          return iterator;
        },
      };
    },
    dispose() {
      if (disposed) {
        return;
      }
      disposed = true;
      try {
        model.stop_generation();
        model.free();
      } catch {
        // Ignore disposal errors
      }
    },
  };
}
