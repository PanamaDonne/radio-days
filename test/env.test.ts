import assert from "node:assert/strict";
import test from "node:test";

import { DEFAULT_HOUSE_URL } from "../src/config.ts";
import { adminBindHost, configuredEnv } from "../src/env.ts";
import { isLocalWebSocketUrl } from "../src/local-url.ts";
import { houseBindHost, radioServerUrl } from "../src/radio-main.ts";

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
