// Speech to text, on this device: OpenAI's Whisper (open source) running in WebAssembly, off the main
// thread. The sound never leaves the browser. Only the model is downloaded, once, from Hugging Face.
import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import wasm from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import { cleanText } from '../shared/recording';
import type { FromWorker, ToWorker } from './transcribe';

env.allowLocalModels = false;
const ort = env.backends.onnx.wasm!;
ort.wasmPaths = { wasm: new URL(wasm, self.location.href).href };
ort.numThreads = 1; // several threads need page-wide isolation, which would break embeds
ort.proxy = false;

const say = (m: FromWorker) => (self as unknown as Worker).postMessage(m);
let model: Promise<AutomaticSpeechRecognitionPipeline> | null = null;

self.onmessage = async (e: MessageEvent<ToWorker>) => {
  const m = e.data;
  try {
    if (m.type === 'load') {
      const got = new Map<string, number>();
      model = pipeline('automatic-speech-recognition', m.model, {
        revision: m.revision,
        dtype: 'q8',
        device: 'wasm',
        progress_callback: (p: { status: string; file?: string; loaded?: number }) => {
          if (p.status !== 'progress' || !p.file) return;
          got.set(p.file, p.loaded ?? 0);
          say({ type: 'loading', bytes: [...got.values()].reduce((a, b) => a + b, 0) });
        },
      }) as Promise<AutomaticSpeechRecognitionPipeline>;
      await model;
      say({ type: 'ready' });
    } else {
      const out = await (await model!)(m.pcm, { language: m.lang, task: 'transcribe' });
      say({ type: 'text', i: m.i, text: cleanText((Array.isArray(out) ? out[0] : out).text) });
    }
  } catch (err) {
    say({ type: 'failed', stage: m.type, error: (err as Error)?.message || String(err) });
  }
};
