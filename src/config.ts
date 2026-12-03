import { WHISPER_BASE } from "./models.ts";
import { PIPER_ENGLISH_VOICE } from "./speech.ts";

export const HOUSE_PORT = 8_097;
export const DEFAULT_HOUSE_URL = "ws://127.0.0.1:8097";

export const sharedConfig = {
  whisperModel: WHISPER_BASE,
  piperVoice: PIPER_ENGLISH_VOICE,
  wakeWordId: "hey_jarvis",
  wakePhrase: "Hey Jarvis",
  sampleRateHz: 16_000,
  tokenCap: 4_000,
  providerId: "local-model",
} as const;

export type RadioConfig = typeof sharedConfig & {
  audioDevice: string;
};

export function resolveConfig(audioDevice: string): RadioConfig {
  return { ...sharedConfig, audioDevice };
}

export function loadConfigFile(file: Record<string, unknown>): RadioConfig {
  const audioDevice =
    typeof file.audioDevice === "string" && file.audioDevice.length > 0 ? file.audioDevice : "default";
  return resolveConfig(audioDevice);
}
