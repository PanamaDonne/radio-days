import { EN } from "./messages.ts";

const REPORTED = new Set<string>([
  EN.unknownArg,
  EN.audioMissing,
  EN.serverUnreachable,
  EN.serverRemote,
  EN.wakeMissing,
  EN.wakeCutoff,
  EN.voiceMissing,
  EN.memoryRemote,
  EN.memoryFailed,
]);

export type RadioArgs = {
  audioDevice: string | null;
  server: boolean;
};

export function parseRadioArgs(argv: readonly string[]): RadioArgs {
  let audioDevice: string | null = null;
  let server = false;
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === undefined) continue;
    if (arg === "--server") {
      server = true;
      continue;
    }
    if (arg === "--audio-device") {
      const device = argv[index + 1];
      if (device === undefined || device.startsWith("-") || device.trim().length === 0) {
        throw new Error(EN.audioMissing);
      }
      audioDevice = device;
      index += 1;
      continue;
    }
    throw new Error(EN.unknownArg);
  }
  return { audioDevice, server };
}

export function reportedFailure(error: unknown): string {
  if (error instanceof Error && REPORTED.has(error.message)) return error.message;
  return EN.failed;
}
