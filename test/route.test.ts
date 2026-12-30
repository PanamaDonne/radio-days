import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { EN } from "../src/messages.ts";
import { classifyQuestion, clockReply, questionLanguage, routeCompleter } from "../src/route.ts";
import { PendingReplies } from "../src/pending-replies.ts";
import { botCompleter } from "../src/bot-reply.ts";

const config = resolveConfig("default");
const NOW = new Date("2026-12-30T14:32:00");

function botEnv(): NodeJS.ProcessEnv {
  return {
    RADIO_DAYS_WEBHOOK_URL: "https://webhook.example/hook",
    RADIO_DAYS_WEBHOOK_SECRET: "webhook-secret",
    RADIO_DAYS_CALLBACK_URL: "https://radio.example/callback",
    RADIO_DAYS_CALLBACK_SECRET: "callback-secret",
    RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
    RADIO_DAYS_MODEL: "llama3.2",
    RADIO_DAYS_API_KEY: "fake-key",
  };
}

test("simple questions stay local and personal or fresh questions go to the bot", () => {
  const cases: { question: string; path: "local" | "bot" }[] = [
    { question: "Vad är klockan?", path: "local" },
    { question: "What time is it?", path: "local" },
    { question: "Vilket datum är det?", path: "local" },
    { question: "What is the weather?", path: "local" },
    { question: "Hur är vädret?", path: "local" },
    { question: "Hej, hur mår du?", path: "local" },
    { question: "What is the capital of France?", path: "local" },
    { question: "Vad är huvudstaden i Frankrike?", path: "local" },
    { question: "What is on my calendar today?", path: "bot" },
    { question: "Har jag fått någon mejl?", path: "bot" },
    { question: "Any new GitHub issues?", path: "bot" },
    { question: "What's open in Linear?", path: "bot" },
    { question: "Berätta något intressant om huset.", path: "bot" },
    { question: "Can you check that thing from earlier?", path: "bot" },
  ];
  for (const entry of cases) {
    assert.equal(classifyQuestion(entry.question), entry.path, entry.question);
  }
});

test("an unsure question is forwarded to the bot", () => {
  assert.equal(classifyQuestion("Kan du kolla det där?"), "bot");
  assert.equal(classifyQuestion(""), "bot");
});

test("time and date are answered from the home server clock", () => {
  assert.equal(clockReply("Vad är klockan?", NOW, "sv"), "Klockan är 14.32.");
  assert.equal(clockReply("What time is it?", NOW, "en"), "It is 2:32 PM.");
  assert.match(clockReply("Vilket datum är det?", NOW, "sv") ?? "", /2026/);
  assert.match(clockReply("What day is it?", NOW, "en") ?? "", /2026/);
  assert.equal(clockReply("What is the weather?", NOW, "en"), null);
});

test("the clock shortcut answers only a whole current-time or today's-date question", () => {
  const clockQuestions = [
    "What time is it?",
    "What time is it now?",
    "Vad är klockan?",
    "Vad är klockan nu?",
    "What day is it?",
    "What day is it today?",
    "What is today's date?",
    "Vilket datum är det?",
    "Vilken dag är det idag?",
  ];
  for (const question of clockQuestions) {
    assert.notEqual(clockReply(question, NOW, questionLanguage(question)), null, question);
  }
  const otherQuestions = [
    "What time does the sun set?",
    "What time is it in Tokyo?",
    "What day is Christmas?",
    "What date is Easter?",
    "Vilken dag fyller mamma år?",
    "Datum för påsk?",
    "Klockan tre ska jag gå.",
    "Vad är klockan i Tokyo?",
    "Vilket datum är det i Tokyo?",
    "Vilken dag är det idag i Tokyo?",
  ];
  for (const question of otherQuestions) {
    assert.equal(clockReply(question, NOW, "en"), null, question);
  }
});

test("a local clock question does not call the webhook or the chat model", async () => {
  let webhook = 0;
  let model = 0;
  const complete = routeCompleter({
    config,
    env: botEnv(),
    now: () => NOW,
    bot: botCompleter({
      env: botEnv(),
      pending: new PendingReplies(),
      tokenCap: 4_000,
      fetchImpl: async () => {
        webhook += 1;
        return new Response(null, { status: 202 });
      },
    }),
    fetchImpl: async () => {
      model += 1;
      return new Response("no");
    },
  });
  const reply = await complete("Vad är klockan?", 0);
  assert.equal(reply.path, "local");
  assert.equal(reply.calledModel, false);
  assert.equal(reply.text, "Klockan är 14.32.");
  assert.equal(webhook, 0);
  assert.equal(model, 0);
});

test("an unrelated time or date question is not answered from the clock", async () => {
  const questions = [
    "What time does the sun set?",
    "What time is it in Tokyo?",
    "What day is Christmas?",
    "What date is Easter?",
    "Vilken dag fyller mamma år?",
    "Datum för påsk?",
    "Klockan tre ska jag gå.",
  ];
  for (const question of questions) {
    const complete = routeCompleter({
      config,
      env: botEnv(),
      now: () => NOW,
      bot: async () => ({ text: "bot-answer", calledModel: true, path: "bot" }),
      fetchImpl: async () =>
        Response.json({
          choices: [{ message: { content: "local-model-answer" } }],
          usage: { total_tokens: 8 },
        }),
    });
    const reply = await complete(question, 0);
    assert.notEqual(reply.text, "It is 2:32 PM.", question);
    assert.notEqual(reply.text, "Klockan är 14.32.", question);
    assert.equal(reply.text.startsWith("Today is "), false, question);
    assert.equal(reply.text.startsWith("Idag är "), false, question);
  }
});

test("an empty or missing chat model still answers weather with llama3.2", async () => {
  const emptyModel = { ...botEnv(), RADIO_DAYS_MODEL: "" };
  const missingModel = { ...botEnv() };
  delete missingModel.RADIO_DAYS_MODEL;
  for (const env of [emptyModel, missingModel]) {
    let modelName = "";
    const complete = routeCompleter({
      config,
      env,
      bot: async () => ({ text: "bot-answer", calledModel: true, path: "bot" }),
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as { model?: string };
        modelName = body.model ?? "";
        return Response.json({
          choices: [{ message: { content: "It is cloudy." } }],
          usage: { total_tokens: 8 },
        });
      },
    });
    const reply = await complete("What is the weather?", 0);
    assert.notEqual(reply.text, EN.modelMissing);
    assert.equal(reply.text, "It is cloudy.");
    assert.equal(modelName, "llama3.2");
  }
});

test("a weather question is answered by the local model and does not call the webhook", async () => {
  let webhook = 0;
  let modelUrl = "";
  const complete = routeCompleter({
    config,
    env: botEnv(),
    bot: botCompleter({
      env: botEnv(),
      pending: new PendingReplies(),
      tokenCap: 4_000,
      fetchImpl: async () => {
        webhook += 1;
        return new Response(null, { status: 202 });
      },
    }),
    fetchImpl: async (url) => {
      modelUrl = url;
      return Response.json({
        choices: [{ message: { content: "Det är mulet." } }],
        usage: { total_tokens: 8 },
      });
    },
  });
  const reply = await complete("Hur är vädret?", 0);
  assert.equal(reply.path, "local");
  assert.equal(reply.calledModel, true);
  assert.equal(reply.text, "Det är mulet.");
  assert.equal(webhook, 0);
  assert.equal(modelUrl.startsWith("http://127.0.0.1:11434/"), true);
});

test("a calendar question is posted to the bot and does not call the local model", async () => {
  const pending = new PendingReplies();
  let webhook = 0;
  let model = 0;
  const complete = routeCompleter({
    config,
    env: botEnv(),
    bot: botCompleter({
      env: botEnv(),
      pending,
      tokenCap: 4_000,
      createId: () => "req-cal",
      fetchImpl: async () => {
        webhook += 1;
        queueMicrotask(() => {
          pending.deliver("req-cal", { text: "Du har ett möte klockan tre.", action: null });
        });
        return new Response(null, { status: 202 });
      },
    }),
    fetchImpl: async () => {
      model += 1;
      return new Response("no");
    },
  });
  const reply = await complete("What is on my calendar today?", 0);
  assert.equal(reply.path, "bot");
  assert.equal(reply.text, "Du har ett möte klockan tre.");
  assert.equal(webhook, 1);
  assert.equal(model, 0);
});

test("local model failure kinds speak a short error and do not fall through to the bot", async () => {
  const cases: { name: string; fetchImpl: () => Promise<Response> }[] = [
    {
      name: "timeout",
      fetchImpl: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })),
    },
    { name: "5xx", fetchImpl: async () => new Response("no", { status: 503 }) },
    { name: "4xx", fetchImpl: async () => new Response("no", { status: 401 }) },
  ];
  for (const entry of cases) {
    let webhook = 0;
    const complete = routeCompleter({
      config,
      env: botEnv(),
      bot: botCompleter({
        env: botEnv(),
        pending: new PendingReplies(),
        tokenCap: 4_000,
        fetchImpl: async () => {
          webhook += 1;
          return new Response(null, { status: 202 });
        },
      }),
      fetchImpl: entry.fetchImpl,
    });
    await assert.rejects(complete("Hur är vädret?", 0), entry.name);
    assert.equal(webhook, 0, entry.name);
  }
});

test("a local question that contains a protected secret is refused", async () => {
  const secret = "garage code 4821";
  let model = 0;
  const complete = routeCompleter({
    config,
    env: { ...botEnv(), RADIO_DAYS_API_KEY: secret },
    bot: async () => ({ text: "bot", calledModel: true, path: "bot" }),
    fetchImpl: async () => {
      model += 1;
      return new Response("no");
    },
  });
  const reply = await complete(`Vad är klockan ${secret}?`, 0);
  assert.equal(reply.path, "local");
  assert.equal(reply.text, EN.failed);
  assert.equal(reply.text.includes(secret), false);
  assert.equal(model, 0);
});

test("a public model address is refused on the local path", async () => {
  let called = false;
  const complete = routeCompleter({
    config,
    env: { ...botEnv(), RADIO_DAYS_PROVIDER_BASE_URL: "https://chat.example/v1" },
    bot: async () => ({ text: "bot", calledModel: true, path: "bot" }),
    fetchImpl: async () => {
      called = true;
      return new Response("no");
    },
  });
  const reply = await complete("How are you?", 0);
  assert.equal(called, false);
  assert.equal(reply.path, "local");
  assert.equal(reply.text, EN.modelRemote);
});
