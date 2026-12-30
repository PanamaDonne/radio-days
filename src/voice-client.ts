import { EN } from "./messages.ts";
import { resolveSpeech, speakKokoro, type SpeechSelection } from "./speech.ts";
import { spawnWorker } from "./worker-process.ts";

export type VoiceReply = { pcm: Buffer; sampleRateHz: number };

export type VoiceHandle = {
  stop: () => void;
  transcribe: (pcm: Buffer) => Promise<string>;
  speak: (text: string) => Promise<VoiceReply>;
};

type VoiceProcess = {
  stdin: { write(chunk: string): unknown } | null;
  on(event: string, listener: () => void): unknown;
  kill(): void;
};

type VoiceLines = {
  push(line: string): void;
  next(): Promise<string>;
};

export type VoiceDeps = {
  spawnVoice?: (overlay: NodeJS.ProcessEnv) => { child: VoiceProcess; lines: VoiceLines };
  fetchImpl?: (url: string, init?: RequestInit) => Promise<Response>;
  lookupHost?: (hostname: string) => Promise<readonly string[]>;
};

export async function openHouseVoice(
  env: NodeJS.ProcessEnv,
  deps: VoiceDeps = {},
): Promise<{ ok: true; voice: VoiceHandle } | { ok: false; text: string }> {
  const resolved = resolveSpeech(env);
  if (!resolved.ok) return resolved;
  try {
    const voice = await startVoice(resolved.selection, env, deps);
    return { ok: true, voice };
  } catch {
    return { ok: false, text: EN.voiceMissing };
  }
}

async function startVoice(
  selection: SpeechSelection,
  env: NodeJS.ProcessEnv,
  deps: VoiceDeps,
): Promise<VoiceHandle> {
  const spawnVoice =
    deps.spawnVoice ??
    ((overlay: NodeJS.ProcessEnv) => spawnWorker("scripts/voice-worker.py", overlay));
  const fetchImpl = deps.fetchImpl ?? ((url: string, init?: RequestInit) => fetch(url, init));
  const { child, lines } = spawnVoice({
    RADIO_DAYS_TTS: selection.engine,
    RADIO_DAYS_TTS_VOICE: selection.voice,
  });
  let readySeen = false;
  let language: "en" | "sv" = "en";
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
      const response = JSON.parse(await lines.next()) as { text?: string; language?: string };
      language = response.language === "sv" ? "sv" : "en";
      return typeof response.text === "string" ? response.text : "";
    },
    async speak(text: string): Promise<VoiceReply> {
      switch (selection.engine) {
        case "piper":
          return speakPiper(child, lines, text, language);
        case "kokoro": {
          const spoken = await speakKokoro({
            selection,
            text,
            apiKey: env.RADIO_DAYS_TTS_API_KEY ?? "",
            fetchImpl,
            lookupHost: deps.lookupHost,
          });
          if (!spoken.ok) throw new Error(spoken.text);
          return spoken.audio;
        }
        default: {
          const unreachable: never = selection.engine;
          throw new Error(unreachable);
        }
      }
    },
  };
}

async function speakPiper(
  child: VoiceProcess,
  lines: VoiceLines,
  text: string,
  language: "en" | "sv",
): Promise<VoiceReply> {
  child.stdin?.write(`${JSON.stringify({ op: "speak", text, language })}\n`);
  const response = JSON.parse(await lines.next()) as { pcmBase64?: string; sampleRateHz?: number };
  if (typeof response.pcmBase64 !== "string" || typeof response.sampleRateHz !== "number") {
    throw new Error(EN.voiceMissing);
  }
  return { pcm: Buffer.from(response.pcmBase64, "base64"), sampleRateHz: response.sampleRateHz };
}
