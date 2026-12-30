import { randomUUID } from "node:crypto";

import { estimateTokens } from "./provider.ts";
import { EN } from "./messages.ts";
import { PendingReplies, RequestCancelled, RequestTimedOut } from "./pending-replies.ts";
import { textContainsSecret } from "./secrets.ts";
import type { Reply } from "./turn.ts";
import { applySpotifyAction, type SpotifyControl } from "./spotify.ts";
import { postWebhook, readBotConfig, type FetchLike } from "./webhook.ts";
import { secretValues } from "./worker-env.ts";

export function botCompleter(input: {
  env: NodeJS.ProcessEnv;
  pending: PendingReplies;
  tokenCap: number;
  fetchImpl?: FetchLike;
  createId?: () => string;
  spotify?: SpotifyControl;
}): (command: string, usedTokens: number, signal?: AbortSignal) => Promise<Reply> {
  const fetchImpl = input.fetchImpl ?? ((url, init) => fetch(url, init));
  const createId = input.createId ?? randomUUID;
  return async (command, usedTokens, signal) => {
    const idle = { calledModel: false, usedTokens, path: "bot" as const };
    const config = readBotConfig(input.env);
    if (config === null) return { ...idle, text: EN.webhookMissing };
    const protectedText = secretValues(input.env);
    if (textContainsSecret(command, protectedText)) return { ...idle, text: EN.failed };
    const promptTokens = estimateTokens(command);
    if (usedTokens + promptTokens > input.tokenCap) return { ...idle, text: EN.tokenCap };

    if (signal?.aborted) throw new RequestCancelled();
    const requestId = createId();
    const waiting = input.pending.wait(requestId, config.timeoutMs, signal);
    void waiting.catch(() => undefined);
    try {
      if (signal?.aborted) throw new RequestCancelled();
      await postWebhook({
        config,
        transcript: command,
        requestId,
        fetchImpl,
        signal,
      });
      const callback = await waiting;
      const text = await applySpotifyAction(callback, input.spotify, signal);
      return {
        text,
        calledModel: true,
        usedTokens: usedTokens + promptTokens + estimateTokens(text),
        path: "bot",
      };
    } catch (error) {
      input.pending.cancel(requestId);
      let waitError: unknown;
      try {
        await waiting;
      } catch (caught) {
        waitError = caught;
      }
      if (error instanceof RequestCancelled || signal?.aborted) throw new RequestCancelled();
      if (error instanceof RequestTimedOut || waitError instanceof RequestTimedOut) {
        return { ...idle, text: EN.webhookTimeout };
      }
      return { ...idle, text: EN.webhookFailed };
    }
  };
}
