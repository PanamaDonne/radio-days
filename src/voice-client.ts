import type { ChildProcess } from "node:child_process";

import { EN } from "./messages.ts";
import { LineQueue, spawnWorker } from "./worker-process.ts";

export type VoiceReply = { pcm: Buffer; sampleRateHz: number };

export type VoiceHandle = {
  stop: () => void;
  transcribe: (pcm: Buffer) => Promise<string>;
  speak: (text: string) => Promise<VoiceReply>;
};

export async function startVoice(
  spawnVoice: () => { child: ChildProcess; lines: LineQueue } = () => spawnWorker("scripts/voice-worker.py"),
): Promise<VoiceHandle> {
  const { child, lines } = spawnVoice();
  let readySeen = false;
  const wakeClosed = (): void => {
    if (!readySeen) lines.push("{\"op\":\"error\"}");
  };
  child.on("error", wakeClosed);
  child.on("close", wakeClosed);
  const ready = JSON.parse(await lines.next()) as { op?: string };
  readySeen = ready.op === "ready";
  if (ready.op !== "ready") {
    child.kill();
    throw new Error(EN.voiceMissing);
  }
  return {
    stop(): void {
      child.kill();
    },
    async transcribe(pcm: Buffer): Promise<string> {
      child.stdin?.write(
        `${JSON.stringify({ op: "transcribe", pcmBase64: pcm.toString("base64"), sampleRateHz: 16_000 })}\n`,
      );
      const response = JSON.parse(await lines.next()) as { text?: string };
      return typeof response.text === "string" ? response.text : "";
    },
    async speak(text: string): Promise<VoiceReply> {
      child.stdin?.write(`${JSON.stringify({ op: "speak", text })}\n`);
      const response = JSON.parse(await lines.next()) as { pcmBase64?: string; sampleRateHz?: number };
      if (typeof response.pcmBase64 !== "string" || typeof response.sampleRateHz !== "number") {
        throw new Error(EN.voiceMissing);
      }
      return { pcm: Buffer.from(response.pcmBase64, "base64"), sampleRateHz: response.sampleRateHz };
    },
  };
}
