// The transcription models and where their files are. Files live in audio-models/ (served next to the app, fetched
// when a transcription starts, kept by the service worker): Basic Pitch is in git; Transkun (57 MB) is not - a build
// takes it along when the files are there, and audio-models/models.json names what this build has (scripts/build.mjs).
export type ModelId = "basic-pitch" | "transkun";

export interface AudioModel {
  id: ModelId;
  /** the network, in the order audiorun.ts wants */
  files: string[];
  /** mono samples per second */
  rate: number;
}

export const AUDIO_MODELS: Record<ModelId, AudioModel> = {
  "basic-pitch": { id: "basic-pitch", files: ["basic-pitch.onnx"], rate: 22050 },
  // the ONNX export huggingface.co/TuesdayCrowd/transkun-onnx (MIT) of Transkun V2 (MIT)
  transkun: { id: "transkun", files: ["transkun.onnx", "transkun-heads.onnx"], rate: 44100 },
};

export const MODELS_DIR = "audio-models/";
/** What a build without a list has. */
export const DEFAULT_MODELS: ModelId[] = ["basic-pitch"];

/** The best model of a models.json: accuracy first. */
export function bestModel(list: unknown): ModelId {
  return Array.isArray(list) && list.includes("transkun") ? "transkun" : "basic-pitch";
}
