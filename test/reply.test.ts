import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { replyTo } from "../src/reply.ts";
import { SV } from "../src/swedish.ts";

const config = resolveConfig("default");

test("replyTo calls only the local server named in the environment", async () => {
  let url = "";
  let authorization: string | null = "unset";
  let redirect: RequestRedirect | undefined;
  const called = await replyTo("vad är klockan", config, 0, {
    RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
    RADIO_DAYS_MODEL: "local-model",
    RADIO_DAYS_API_KEY: "fake-key",
  }, async (target, init) => {
    url = target;
    authorization = new Headers(init?.headers).get("authorization");
    redirect = init?.redirect;
    return Response.json({
      choices: [{ message: { content: "Den är tre." } }],
      usage: { total_tokens: 12 },
    });
  });

  assert.equal(called.calledModel, true);
  assert.equal(called.text, "Den är tre.");
  assert.equal(url.startsWith("http://127.0.0.1:11434/"), true);
  assert.equal(authorization, "Bearer fake-key");
  assert.equal(redirect, "error");
});

test("replyTo does not call a public address, link-local, or a cloud URL", async () => {
  for (const baseUrl of [
    "https://chat.example/v1",
    "http://8.8.8.8/v1",
    "http://169.254.169.254/v1",
    "http://[fe80::1]/v1",
  ]) {
    let called = false;
    const result = await replyTo("vad är klockan", config, 0, {
      RADIO_DAYS_PROVIDER_BASE_URL: baseUrl,
      RADIO_DAYS_MODEL: "local-model",
      RADIO_DAYS_API_KEY: "fake-key",
    }, async () => {
      called = true;
      return new Response("no");
    });

    assert.equal(called, false, baseUrl);
    assert.equal(result.calledModel, false, baseUrl);
    assert.equal(result.text, SV.modelRemote, baseUrl);
    assert.equal(result.text.includes("fake-key"), false, baseUrl);
  }
});
