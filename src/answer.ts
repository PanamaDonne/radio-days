import type { Lamp } from "./lamp.ts";
import { settleAfterTurn, handleHeard, type Reply } from "./turn.ts";

export async function answerUtterance(input: {
  pcm: Buffer;
  usedTokens: number;
  speechEndedAt: number;
  lamp: Lamp;
  now: () => number;
  transcribe: (pcm: Buffer) => Promise<string>;
  complete: (command: string, usedTokens: number, signal?: AbortSignal) => Promise<Reply>;
  speak: (text: string) => Promise<{ pcm: Buffer; sampleRateHz: number }>;
  signal?: AbortSignal;
}): Promise<{
  armed: boolean;
  usedTokens: number;
  spoke: boolean;
  speech: { pcm: Buffer; sampleRateHz: number } | null;
  latencyMs: number | null;
  path: "local" | "bot" | null;
}> {
  let text: string;
  try {
    text = await input.transcribe(input.pcm);
  } catch {
    return { armed: false, usedTokens: 0, spoke: false, speech: null, latencyMs: null, path: null };
  }
  let speech: { pcm: Buffer; sampleRateHz: number } | null = null;
  const heard = await handleHeard({
    text,
    playbackActive: false,
    pushToTalk: false,
    armed: true,
    speechEndedAt: input.speechEndedAt,
    lamp: input.lamp,
    complete: (command) => input.complete(command, input.usedTokens, input.signal),
    speak: async (line) => {
      const audio = await input.speak(line);
      speech = audio;
      return { firstByteAt: input.now() };
    },
    signal: input.signal,
  });
  const settled = settleAfterTurn(
    { armed: true, armedAt: input.speechEndedAt, pending: Buffer.alloc(0), usedTokens: input.usedTokens },
    {
      kind: "reply",
      spoke: heard.spoke,
      heardArmed: heard.armed,
      reportedTokens: heard.usedTokens,
      pcm: input.pcm,
    },
    input.now(),
  );
  return {
    armed: settled.armed,
    usedTokens: settled.usedTokens,
    spoke: heard.spoke,
    speech,
    latencyMs: heard.latencyMs,
    path: heard.path,
  };
}
