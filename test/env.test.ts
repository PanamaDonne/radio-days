import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_HOUSE_URL, resolveConfig } from "../src/config.ts";
import { adminBindHost, configuredEnv } from "../src/env.ts";
import { isLocalWebSocketUrl } from "../src/local-url.ts";
import { houseBindHost, notingSearch, radioServerUrl, serverNote } from "../src/radio-main.ts";
import { houseCompleter } from "../src/reply.ts";
import { scriptedHear } from "./heard-script.ts";

test("an empty value from .env is unset", () => {
  assert.equal(configuredEnv({ RADIO_DAYS_BIND_HOST: "" }, "RADIO_DAYS_BIND_HOST"), undefined);
  assert.equal(configuredEnv({ RADIO_DAYS_BIND_HOST: "   " }, "RADIO_DAYS_BIND_HOST"), undefined);
  assert.equal(configuredEnv({}, "RADIO_DAYS_SERVER_URL"), undefined);
  assert.equal(configuredEnv({ RADIO_DAYS_ADMIN_HOST: "" }, "RADIO_DAYS_ADMIN_HOST"), undefined);
  assert.equal(houseBindHost({ RADIO_DAYS_BIND_HOST: "" }), "127.0.0.1");
  assert.equal(houseBindHost({ RADIO_DAYS_BIND_HOST: " 192.168.1.20 " }), "192.168.1.20");
  assert.equal(adminBindHost({ RADIO_DAYS_ADMIN_HOST: "" }), "127.0.0.1");
  assert.equal(adminBindHost({ RADIO_DAYS_ADMIN_HOST: " 100.64.0.2 " }), "100.64.0.2");
  assert.equal(radioServerUrl({ RADIO_DAYS_SERVER_URL: "" }), DEFAULT_HOUSE_URL);
  assert.equal(isLocalWebSocketUrl(radioServerUrl({ RADIO_DAYS_SERVER_URL: "" })), true);
  assert.equal(isLocalWebSocketUrl(""), false);
});

test("a request log keeps what was said and drops a secret", () => {
  const secret = "search-token";
  assert.equal(serverNote("Heard", `play ${secret}\nnow`, [secret]), "Heard: play [REDACTED] now");
  assert.equal(serverNote("Reply", `Playing ${secret}`, [secret]), "Playing [REDACTED]");
});

test("a logged search records the query and the hit count", async () => {
  const lines: string[] = [];
  const seen: string[] = [];
  const session = notingSearch(
    {
      async search(query) {
        seen.push(query);
        return { ok: true, hits: [{ title: "Illmatic", content: "Nas." }] };
      },
    },
    ["search-token"],
    (line) => lines.push(line),
  );
  const found = await session.search("play search-token\nalbum");
  assert.equal(seen[0], "play search-token\nalbum");
  assert.equal(lines[0], "Search: play [REDACTED] album (1)\n");
  assert.equal(found.ok, true);
  const failed = notingSearch(
    { async search() { return { ok: false, reason: "failed" }; } },
    [],
    (line) => lines.push(line),
  );
  await failed.search("Nirvana album spotify");
  assert.equal(lines[1], "Search: Nirvana album spotify (failed)\n");
});

test("the house server logs the catalog search for a first album", async () => {
  const lines: string[] = [];
  const complete = houseCompleter(
    resolveConfig("default"),
    {
      RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
      RADIO_DAYS_MODEL: "local-model",
      RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
      RADIO_DAYS_SEARCH_TOKEN: "search-token",
    },
    "/tmp/radio-days-missing-home",
    async (url) => {
      const parsed = new URL(url);
      if (parsed.hostname === "musicbrainz.org") {
        if (parsed.pathname === "/ws/2/artist") {
          return Response.json({ artists: [{ id: "11111111-1111-4111-8111-111111111111", name: "Nas", score: 100 }] });
        }
        return Response.json({
          "release-group-count": 1,
          "release-groups": [{ title: "Illmatic", "primary-type": "Album", "secondary-types": [], "first-release-date": "1994-04-19" }],
        });
      }
      if (!url.includes("/search")) throw new Error("opened");
      assert.equal(url.includes("search-token"), false);
      return Response.json({ results: [] });
    },
    async () => ["203.0.113.10"],
    null,
    null,
    scriptedHear,
    undefined,
    (session) => notingSearch(session, ["search-token"], (line) => lines.push(line)),
    {
      spotifyApp: {
        async running() {
          return true;
        },
        async play() {
          return { text: "", subject: { title: "", artist: "" } };
        },
        async reachesRadio() {
          return true;
        },
      },
    },
  );
  await complete("Play the first album by Nas", 0);
  assert.equal(lines[0], 'Search: "Illmatic" "Nas" album spotify (0)\n');
  assert.equal(lines.some((line) => line.includes("search-token")), false);
});
