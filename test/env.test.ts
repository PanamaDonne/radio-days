import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { DEFAULT_HOUSE_URL } from "../src/config.ts";
import { configuredEnv } from "../src/env.ts";
import { isLocalWebSocketUrl } from "../src/local-url.ts";
import { houseBindHost, radioServerUrl } from "../src/radio-main.ts";

test("an empty value from .env is unset", () => {
  assert.equal(configuredEnv({ RADIO_DAYS_BIND_HOST: "" }, "RADIO_DAYS_BIND_HOST"), undefined);
  assert.equal(configuredEnv({ RADIO_DAYS_BIND_HOST: "   " }, "RADIO_DAYS_BIND_HOST"), undefined);
  assert.equal(configuredEnv({}, "RADIO_DAYS_SERVER_URL"), undefined);
  assert.equal(houseBindHost({ RADIO_DAYS_BIND_HOST: "" }), "127.0.0.1");
  assert.equal(houseBindHost({ RADIO_DAYS_BIND_HOST: " 192.168.1.20 " }), "192.168.1.20");
  assert.equal(radioServerUrl({ RADIO_DAYS_SERVER_URL: "" }), DEFAULT_HOUSE_URL);
  assert.equal(isLocalWebSocketUrl(radioServerUrl({ RADIO_DAYS_SERVER_URL: "" })), true);
  assert.equal(isLocalWebSocketUrl(""), false);

  const radio = readFileSync(new URL("../src/radio-main.ts", import.meta.url), "utf8");
  const admin = readFileSync(new URL("../src/admin/main.ts", import.meta.url), "utf8");
  assert.match(radio, /houseBindHost\(process\.env\)/);
  assert.match(radio, /radioServerUrl\(process\.env\)/);
  assert.match(radio, /discardStderr\(mic\)/);
  assert.match(admin, /configuredEnv\(process\.env, "RADIO_DAYS_ADMIN_HOST"\)/);
});
