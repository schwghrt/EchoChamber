// Speech to text for the Transcript tab (Sam, 2026-12-21), in a worker so
// the page stays responsive. Whisper runs in the browser through
// transformers.js: on the graphics card (WebGPU) where there is one, else on
// the processor (WebAssembly). The model is downloaded from Hugging Face the
// first time and cached by the browser; no audio leaves the computer.
//
// In:  { type: "load", model }           -> progress..., { type: "ready", device }
//      { type: "run", id, audio (Float32Array, 16 kHz) } -> { type: "text", id, text }
import { pipeline, env } from "https://cdn.jsdelivr.net/npm/@huggingface/transformers@3.8.1";

env.allowLocalModels = false;
let asr = null, loading = null, device = "wasm";

async function load(model) {
  device = (await navigator.gpu?.requestAdapter?.()) ? "webgpu" : "wasm";
  const files = new Map();
  const progress = (p) => {
    if (p.status === "progress" && p.file) {
      files.set(p.file, { loaded: p.loaded || 0, total: p.total || 0 });
      let loaded = 0, total = 0;
      for (const f of files.values()) (loaded += f.loaded), (total += f.total);
      postMessage({ type: "progress", loaded, total });
    }
  };
  const opts = { device, progress_callback: progress };
  // WebGPU: full-precision encoder, 4-bit decoder (fast, accurate). WASM: 8-bit.
  opts.dtype = device === "webgpu" ? { encoder_model: "fp32", decoder_model_merged: "q4" } : "q8";
  try {
    asr = await pipeline("automatic-speech-recognition", model, opts);
  } catch (e) {
    if (device !== "webgpu") throw e;
    device = "wasm"; // a card that can't run it: fall back to the processor
    asr = await pipeline("automatic-speech-recognition", model, { device, dtype: "q8", progress_callback: progress });
  }
  postMessage({ type: "ready", device });
}

onmessage = async (e) => {
  const m = e.data;
  try {
    if (m.type === "load") {
      asr = null;
      loading = load(m.model);
      await loading;
    } else if (m.type === "run") {
      await loading;
      const out = await asr(m.audio, { chunk_length_s: 30, stride_length_s: 5 });
      postMessage({ type: "text", id: m.id, text: (out.text || "").trim() });
    }
  } catch (err) {
    postMessage({ type: "error", id: m.id, error: String(err?.message || err) });
  }
};
