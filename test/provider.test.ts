import assert from "node:assert/strict";
import test from "node:test";

import { CHAT_TIMEOUT_MS, completeChat, type ChatInput } from "../src/provider.ts";
import { EN } from "../src/messages.ts";
import { settleAfterTurn, type ListenFields } from "../src/turn.ts";

const KEY = "fake-key";
const USER = "MARKER-USER-TEXT";
const LOCAL = "http://127.0.0.1:11434/v1";

function input(overrides: Partial<ChatInput> = {}): ChatInput {
  return {
    apiKey: KEY,
    baseUrl: LOCAL,
    model: "local-model",
    providerId: "local-model",
    userText: "what time is it",
    tokenCap: 4_000,
    usedTokens: 0,
    fetchImpl: async () => {
      throw new Error("fetch was not stubbed");
    },
    ...overrides,
  };
}

function dump(error: Error): string {
  const parts = [error.message, error.stack ?? ""];
  let cause: unknown = error.cause;
  while (cause instanceof Error) {
    parts.push(cause.message, cause.stack ?? "");
    cause = cause.cause;
  }
  return parts.join("\n");
}

function okReply(content: string, totalTokens: number): Response {
  return Response.json({
    choices: [{ message: { content } }],
    usage: { total_tokens: totalTokens },
  });
}

test("an https cloud URL or a public IP does not call the model", async () => {
  for (const baseUrl of [
    "https://chat.example/v1",
    "https://api.example.com/v1",
    "http://8.8.8.8:11434/v1",
    "http://1.1.1.1/v1",
    "https://203.0.113.10/v1",
    "http://[2001:db8::1]/v1",
    "http://evillocal/v1",
    "http://169.254.169.254/v1",
    "http://[fe80::1]/v1",
  ]) {
    let called = false;
    const result = await completeChat(
      input({
        baseUrl,
        apiKey: ` ${KEY} `,
        userText: USER,
        fetchImpl: async () => {
          called = true;
          return new Response(`BODYMARKER ${KEY}`, { status: 200 });
        },
      }),
    );

    assert.equal(called, false, baseUrl);
    assert.equal(result.calledModel, false, baseUrl);
    assert.equal(result.text, EN.modelRemote, baseUrl);
    assert.equal(result.text.includes(KEY), false, baseUrl);
    assert.equal(result.text.includes(USER), false, baseUrl);
  }
});

test("a local call sends the utterance and a bearer token only to that server", async () => {
  let url = "";
  let authorization: string | undefined;
  let redirect: RequestRedirect | undefined;
  let body = "";
  const result = await completeChat(
    input({
      recalledFacts: ["stored-note-marker"],
      fetchImpl: async (target, init) => {
        url = target;
        const headers = new Headers(init?.headers);
        authorization = headers.get("authorization") ?? undefined;
        redirect = init?.redirect;
        body = String(init?.body);
        return okReply("It is three.", 40);
      },
    }),
  );

  assert.equal(result.calledModel, true);
  assert.equal(result.text, "It is three.");
  assert.equal(result.usedTokens, 40);
  assert.equal(url.startsWith("http://127.0.0.1:11434/"), true);
  assert.equal(authorization, `Bearer ${KEY}`);
  assert.equal(redirect, "manual");
  assert.match(body, /what time is it/);
  assert.match(body, /Answer briefly in English/);
  assert.equal(body.includes("tools"), false);
  assert.equal(body.includes("habit"), false);
  assert.equal(body.includes("stored-note-marker"), false);
  assert.equal(body.includes("audio"), false);
});

test("localhost or a .local name that resolves to a public address is not called", async () => {
  for (const baseUrl of [
    "http://localhost:11434/v1",
    "http://LOCALHOST:11434/v1",
    "http://homeserver.local:11434/v1",
    "https://radio-days.local:11434/v1",
  ]) {
    let called = false;
    const result = await completeChat(
      input({
        baseUrl,
        lookupHost: async () => ["8.8.8.8"],
        fetchImpl: async () => {
          called = true;
          return okReply("from the cloud", 4);
        },
      }),
    );

    assert.equal(called, false, baseUrl);
    assert.equal(result.calledModel, false, baseUrl);
    assert.equal(result.text, EN.modelRemote, baseUrl);
  }
});

test("a name that resolves to a local address and a public address is not called", async () => {
  let called = false;
  const result = await completeChat(
    input({
      baseUrl: "http://radio-days.local:11434/v1",
      lookupHost: async () => ["192.168.1.20", "1.1.1.1"],
      fetchImpl: async () => {
        called = true;
        return okReply("no", 1);
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(result.text, EN.modelRemote);
});

test("a name that does not resolve is not called", async () => {
  let called = false;
  const result = await completeChat(
    input({
      baseUrl: "http://localhost:11434/v1",
      lookupHost: async () => {
        throw new Error("dns failed");
      },
      fetchImpl: async () => {
        called = true;
        return okReply("no", 1);
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(result.text, EN.modelRemote);
});

test("a local name is called at the address it resolved to", async () => {
  let target = "";
  const result = await completeChat(
    input({
      apiKey: "",
      baseUrl: "http://radio-days.local:11434/v1",
      lookupHost: async () => ["192.168.1.20"],
      fetchImpl: async (url) => {
        target = url;
        return okReply("Hi.", 4);
      },
    }),
  );

  assert.equal(result.calledModel, true);
  assert.equal(new URL(target).hostname, "192.168.1.20");
  assert.equal(result.text, "Hi.");
});

test("a local name that resolves to IPv6 is called at that address", async () => {
  let target = "";
  const result = await completeChat(
    input({
      apiKey: "",
      baseUrl: "http://radio-days.local:11434/v1",
      lookupHost: async () => ["::1"],
      fetchImpl: async (url) => {
        target = url;
        return okReply("Hi.", 2);
      },
    }),
  );

  assert.equal(result.calledModel, true);
  assert.equal(new URL(target).hostname, "[::1]");
  assert.equal(new URL(target).port, "11434");
});

test("an address that is already an IP is not looked up", async () => {
  let lookedUp = false;
  const result = await completeChat(
    input({
      lookupHost: async () => {
        lookedUp = true;
        return ["8.8.8.8"];
      },
      fetchImpl: async () => okReply("Hi.", 4),
    }),
  );

  assert.equal(lookedUp, false);
  assert.equal(result.calledModel, true);
});

test("a redirect is refused and the next address is not requested", async () => {
  const seen: string[] = [];
  const result = await completeChat(
    input({
      fetchImpl: async (url, init) => {
        seen.push(url);
        if (init?.redirect !== "manual") {
          const next = "https://chat.example/v1/chat/completions";
          seen.push(next);
          const response = okReply("from the cloud", 9);
          Object.defineProperty(response, "url", { value: next });
          return response;
        }
        return new Response(null, {
          status: 302,
          headers: { location: "https://chat.example/v1/chat/completions" },
        });
      },
    }),
  );

  assert.deepEqual(seen, ["http://127.0.0.1:11434/v1/chat/completions"]);
  assert.equal(result.calledModel, false);
  assert.equal(result.text, EN.modelRemote);
  assert.equal(result.text.includes(KEY), false);
});

test("a reply whose final address is public is refused", async () => {
  const result = await completeChat(
    input({
      fetchImpl: async () => {
        const response = okReply("from the cloud", 9);
        Object.defineProperty(response, "url", { value: "https://chat.example/v1/chat/completions" });
        return response;
      },
    }),
  );

  assert.equal(result.calledModel, false);
  assert.equal(result.text, EN.modelRemote);
  assert.equal(result.text.includes("from the cloud"), false);
});

test("a bearer token on the home LAN is sent only over https", async () => {
  let called = false;
  const clear = await completeChat(
    input({
      baseUrl: "http://192.168.1.20:11434/v1",
      fetchImpl: async () => {
        called = true;
        return okReply("no", 1);
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(clear.calledModel, false);
  assert.equal(clear.text, EN.keyOnLan);
  assert.equal(clear.text.includes(KEY), false);

  let authorization: string | null = null;
  const secure = await completeChat(
    input({
      baseUrl: "https://192.168.1.20:11434/v1",
      fetchImpl: async (_url, init) => {
        authorization = new Headers(init?.headers).get("authorization");
        return okReply("Hi.", 3);
      },
    }),
  );

  assert.equal(secure.calledModel, true);
  assert.equal(secure.text, "Hi.");
  assert.equal(authorization, `Bearer ${KEY}`);
});

test("a local server without a key is called with no bearer token", async () => {
  let authorization: string | null = "unset";
  await completeChat(
    input({
      apiKey: "   ",
      baseUrl: "https://192.168.1.20:11434/v1",
      fetchImpl: async (_url, init) => {
        authorization = new Headers(init?.headers).get("authorization");
        return okReply("Hi.", 8);
      },
    }),
  );

  assert.equal(authorization, null);
});

test("the conversation cap blocks the call", async () => {
  let called = false;
  const capped = await completeChat(
    input({
      usedTokens: 4_000,
      fetchImpl: async () => {
        called = true;
        return new Response("ok");
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(capped.text, EN.tokenCap);
  assert.equal(capped.calledModel, false);
});

test("a missing model does not call the local server", async () => {
  let called = false;
  const model = await completeChat(
    input({
      model: "  ",
      fetchImpl: async () => {
        called = true;
        return new Response("ok");
      },
    }),
  );

  assert.equal(called, false);
  assert.equal(model.text, EN.modelMissing);
});

test("HTTP failures keep the provider id and status and drop the body, key, and user text", async () => {
  const key = ` ${KEY} `;
  await assert.rejects(
    () =>
      completeChat(
        input({
          apiKey: key,
          userText: USER,
          fetchImpl: async () => new Response(`BODYMARKER ${KEY} ${USER}`, { status: 401 }),
        }),
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      const dumped = dump(error);
      assert.match(error.message, /local-model/);
      assert.match(error.message, /401/);
      assert.equal(dumped.includes("BODYMARKER"), false);
      assert.equal(dumped.includes(KEY), false);
      assert.equal(dumped.includes(USER), false);
      return true;
    },
  );
});

test("a reply, a failed turn, and the ten-second wait each start the token cap over", async () => {
  const conversations = 4;
  const called: boolean[] = [];
  let replied: ListenFields = { armed: false, armedAt: null, pending: Buffer.alloc(0), usedTokens: 0 };
  for (let turn = 0; turn < conversations; turn += 1) {
    const result = await completeChat(
      input({
        usedTokens: replied.usedTokens,
        fetchImpl: async () => okReply("Hej.", 1_500),
      }),
    );
    called.push(result.calledModel);
    replied = settleAfterTurn(
      { ...replied, pending: Buffer.alloc(32_000) },
      {
        kind: "reply",
        spoke: true,
        heardArmed: false,
        reportedTokens: result.usedTokens,
        pcm: Buffer.alloc(32_000),
      },
      5_000,
    );
    assert.equal(replied.usedTokens, 0);
    assert.equal(replied.armed, false);
    assert.equal(replied.armedAt, null);
    assert.equal(replied.pending.length, 0);
  }

  assert.equal(called.length >= 3, true);
  assert.deepEqual(called, [true, true, true, true]);

  for (const kind of ["failed", "timeout"] as const) {
    let state: ListenFields = { armed: true, armedAt: 1, pending: Buffer.alloc(32), usedTokens: 0 };
    for (let turn = 0; turn < conversations; turn += 1) {
      state = { ...state, armed: true, armedAt: 1, pending: Buffer.alloc(32), usedTokens: 3_500 };
      state = settleAfterTurn(state, { kind }, 5_000);
      assert.equal(state.usedTokens, 0, kind);
      assert.equal(state.armed, false, kind);
      assert.equal(state.armedAt, null, kind);
      assert.equal(state.pending.length, 0, kind);
    }
    assert.equal(conversations >= 3, true);
  }
});

test("an open conversation keeps the reported token count until it returns to idle", async () => {
  let state: ListenFields = { armed: true, armedAt: 1, pending: Buffer.alloc(0), usedTokens: 0 };
  const called: boolean[] = [];
  for (let turn = 0; turn < 4; turn += 1) {
    const result = await completeChat(
      input({
        usedTokens: state.usedTokens,
        fetchImpl: async () => okReply("Hej.", 1_500),
      }),
    );
    called.push(result.calledModel);
    state = settleAfterTurn(
      state,
      {
        kind: "reply",
        spoke: false,
        heardArmed: true,
        reportedTokens: result.usedTokens,
        pcm: Buffer.alloc(0),
      },
      5_000,
    );
  }

  assert.deepEqual(called, [true, true, true, false]);
  assert.equal(state.usedTokens > 4_000, true);
  assert.equal(state.armed, true);
});

test("a failed call reports fixed text and keeps the timeout", async () => {
  let signal: AbortSignal | undefined;
  await assert.rejects(
    () =>
      completeChat(
        input({
          apiKey: ` ${KEY} `,
          userText: USER,
          fetchImpl: async (_url, init) => {
            signal = init?.signal ?? undefined;
            const error = new Error(`network ${KEY} ${USER} BODYMARKER`);
            error.cause = new Error(`cause ${KEY} ${USER}`);
            throw error;
          },
        }),
      ),
    (error: unknown) => {
      assert.ok(error instanceof Error);
      const dumped = dump(error);
      assert.equal(error.message, EN.failed);
      assert.equal(dumped.includes(KEY), false);
      assert.equal(dumped.includes(USER), false);
      assert.equal(dumped.includes("BODYMARKER"), false);
      return true;
    },
  );

  assert.ok(signal instanceof AbortSignal);
  assert.equal(CHAT_TIMEOUT_MS, 15_000);
});
