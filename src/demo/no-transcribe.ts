// The preview has no recordings (they would fill the browser's small storage), so it leaves out the
// 15 MB speech-to-text engine. Same exports as src/web/transcribe.ts.
import type * as Real from '../web/transcribe';

export const MODELS: typeof Real.MODELS = {
  quick: { label: 'Quicker', mb: 80, model: 'onnx-community/whisper-base', revision: '27a07b4b52b3a4c5886134bb4320e93e1a4bbc7c' },
  best: { label: 'More accurate, slower', mb: 250, model: 'onnx-community/whisper-small', revision: '36050c46d777d46dc4b5f43f6d90574fc38f8732' },
};
export const transcribe: typeof Real.transcribe = () => Promise.reject(new Error('Recordings aren’t part of the preview.'));
