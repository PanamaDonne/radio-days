import { SV } from "./swedish.ts";

export type RadioArgs = {
  audioDevice: string | null;
};

export function parseRadioArgs(argv: readonly string[]): RadioArgs {
  let audioDevice: string | null = null;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--audio-device") {
      const device = argv[index + 1];
      if (device === undefined || device.startsWith("-") || device.trim().length === 0) {
        throw new Error(SV.audioMissing);
      }
      audioDevice = device;
      index += 1;
      continue;
    }
    throw new Error(SV.unknownArg);
  }
  return { audioDevice };
}

export function reportedFailure(error: unknown): string {
  if (error instanceof Error && (error.message === SV.unknownArg || error.message === SV.audioMissing)) {
    return error.message;
  }
  return SV.failed;
}
