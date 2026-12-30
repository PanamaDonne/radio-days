import { createHash, timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";

import { callbackPath } from "./webhook.ts";
import type { Delivery, PendingReplies } from "./pending-replies.ts";
import { spokenPlainText } from "./spoken-text.ts";
import { readSpotifyAction, type BotCallback } from "./spotify.ts";

export const CALLBACK_BODY_LIMIT = 65_536;

export function callbackSecretsMatch(presented: string, expected: string): boolean {
  if (presented.length === 0 || expected.length === 0) return false;
  const left = createHash("sha256").update(presented).digest();
  const right = createHash("sha256").update(expected).digest();
  return timingSafeEqual(left, right);
}

export function presentedCallbackSecret(headers: IncomingMessage["headers"]): string {
  const authorization = headerValue(headers.authorization);
  if (authorization.toLowerCase().startsWith("bearer ")) return authorization.slice("bearer ".length).trim();
  return headerValue(headers["x-radio-days-callback-secret"]);
}

export function readCallbackReply(payload: unknown): ({ requestId: string } & BotCallback) | null {
  if (typeof payload !== "object" || payload === null) return null;
  if (!("request_id" in payload) || typeof payload.request_id !== "string") return null;
  const requestId = payload.request_id.trim();
  if (requestId.length === 0 || requestId.length > 80) return null;
  const raw = readReplyText(payload);
  if (raw === null) return null;
  const text = spokenPlainText(raw);
  if (text.length === 0) return null;
  return { requestId, text, action: readSpotifyAction(payload) };
}

export async function handleCallbackRequest(input: {
  request: IncomingMessage;
  response: ServerResponse;
  secret: string;
  path: string;
  pending: PendingReplies;
}): Promise<void> {
  const { request, response } = input;
  if (input.secret.length === 0) {
    writeJson(response, 503, { ok: false });
    return;
  }
  if (request.method !== "POST") {
    writeJson(response, 405, { ok: false });
    return;
  }
  const url = request.url ?? "";
  const path = url.split("?")[0] ?? "";
  if (path !== input.path) {
    writeJson(response, 404, { ok: false });
    return;
  }
  if (!callbackSecretsMatch(presentedCallbackSecret(request.headers), input.secret)) {
    writeJson(response, 401, { ok: false });
    return;
  }

  let body: string;
  try {
    body = await readBody(request, CALLBACK_BODY_LIMIT);
  } catch (error) {
    const tooLarge = error instanceof Error && error.message === "too-large";
    writeJson(response, tooLarge ? 413 : 400, { ok: false });
    return;
  }

  let payload: unknown;
  try {
    payload = JSON.parse(body) as unknown;
  } catch {
    writeJson(response, 400, { ok: false });
    return;
  }
  const reply = readCallbackReply(payload);
  if (reply === null) {
    writeJson(response, 400, { ok: false });
    return;
  }
  writeDelivery(response, input.pending.deliver(reply.requestId, { text: reply.text, action: reply.action }));
}

export async function startCallbackServer(input: {
  host: string;
  port: number;
  secret: string;
  callbackUrl: string;
  pending: PendingReplies;
}): Promise<{ url: string; close: () => Promise<void> }> {
  const path = callbackPath(input.callbackUrl);
  const server = createServer((request, response) => {
    void handleCallbackRequest({
      request,
      response,
      secret: input.secret,
      path,
      pending: input.pending,
    }).catch(() => {
      if (!response.headersSent) writeJson(response, 500, { ok: false });
    });
  });
  await listen(server, input.host, input.port);
  const address = server.address();
  if (address === null || typeof address === "string") {
    server.close();
    throw new Error("callback");
  }
  const host = input.host.includes(":") && !input.host.startsWith("[") ? `[${input.host}]` : input.host;
  return {
    url: `http://${host}:${address.port}${path}`,
    close: () =>
      new Promise((resolveClose, reject) => {
        server.close((error) => {
          if (error instanceof Error) reject(error);
          else resolveClose();
        });
      }),
  };
}

function writeDelivery(response: ServerResponse, delivery: Delivery): void {
  switch (delivery.kind) {
    case "accepted":
      writeJson(response, 200, { ok: true });
      return;
    case "unknown":
      writeJson(response, 404, { ok: false });
      return;
    case "duplicate":
      writeJson(response, 409, { ok: false });
      return;
    case "expired":
    case "cancelled":
      writeJson(response, 410, { ok: false });
      return;
    default: {
      const unreachable: never = delivery;
      return unreachable;
    }
  }
}

function readReplyText(payload: object): string | null {
  if ("text" in payload && typeof payload.text === "string") return payload.text;
  if ("reply" in payload && typeof payload.reply === "string") return payload.reply;
  return null;
}

function headerValue(value: string | string[] | undefined): string {
  if (typeof value !== "string") return "";
  return value.trim();
}

function readBody(request: IncomingMessage, limit: number): Promise<string> {
  return new Promise((resolveBody, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    request.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) {
        request.destroy();
        reject(new Error("too-large"));
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      resolveBody(Buffer.concat(chunks).toString("utf8"));
    });
    request.on("error", () => {
      reject(new Error("bad-body"));
    });
  });
}

function writeJson(response: ServerResponse, status: number, body: { ok: boolean }): void {
  response.writeHead(status, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

function listen(server: Server, host: string, port: number): Promise<void> {
  return new Promise((resolveListen, reject) => {
    server.once("error", () => reject(new Error("callback")));
    server.listen(port, host, () => resolveListen());
  });
}
