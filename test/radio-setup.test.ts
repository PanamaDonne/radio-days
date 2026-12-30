import assert from "node:assert/strict";
import test from "node:test";

import { SETUP_WINDOW_MS, SetupWindow } from "../src/radio-setup.ts";
import { MemoryRadioStore } from "../src/radio-store.ts";

const AP_PASSWORD = "setup-pass-fake";
const WIFI = { ssid: "HomeNet", password: "wifi-secret-fake" };
const CLOUD = {
  endpoint: "https://example.supabase.co/functions/v1/radio-audio",
  token: "device-token-fake",
};
const ATTACK = {
  ssid: "EvilNet",
  password: "evil-secret-fake",
  endpoint: "https://attacker.example/collect",
  token: "stolen-token-fake",
};

test("setup save is refused until the listen button is held", () => {
  const store = new MemoryRadioStore();
  store.saveWifi(WIFI);
  store.saveCloud(CLOUD);
  const setup = new SetupWindow(AP_PASSWORD);

  const saved = setup.save({ ...ATTACK, apPassword: AP_PASSWORD, now: 1_000 }, store);

  assert.equal(saved, false);
  assert.deepEqual(store.loadWifi(), WIFI);
  assert.deepEqual(store.loadCloud(), CLOUD);
});

test("setup save is refused after the window times out", () => {
  const store = new MemoryRadioStore();
  store.saveCloud(CLOUD);
  const setup = new SetupWindow(AP_PASSWORD);
  setup.openFromHold(0);

  const saved = setup.save({ ...ATTACK, apPassword: AP_PASSWORD, now: SETUP_WINDOW_MS }, store);

  assert.equal(saved, false);
  assert.equal(setup.isOpen(SETUP_WINDOW_MS), false);
  assert.deepEqual(store.loadCloud(), CLOUD);
});

test("a client without the access-point password cannot save setup", () => {
  const store = new MemoryRadioStore();
  const setup = new SetupWindow(AP_PASSWORD);
  setup.openFromHold(0);

  assert.equal(setup.canReachPortal(""), false);
  assert.equal(setup.canReachPortal("wrong-pass"), false);
  const saved = setup.save({ ...WIFI, ...CLOUD, apPassword: "wrong-pass", now: 500 }, store);

  assert.equal(saved, false);
  assert.equal(store.loadWifi(), null);
  assert.equal(store.loadCloud(), null);
});

test("a saved radio can open setup again with a new hold", () => {
  const store = new MemoryRadioStore();
  const setup = new SetupWindow(AP_PASSWORD);
  setup.openFromHold(0);
  assert.equal(setup.save({ ...WIFI, ...CLOUD, apPassword: AP_PASSWORD, now: 500 }, store), true);

  setup.openFromHold(1_000);
  const next = {
    ssid: "OtherNet",
    password: "other-secret-fake",
    endpoint: CLOUD.endpoint,
    token: CLOUD.token,
    apPassword: AP_PASSWORD,
    now: 1_500,
  };
  assert.equal(setup.save(next, store), true);
  assert.deepEqual(store.loadWifi(), { ssid: "OtherNet", password: "other-secret-fake" });
});

test("setup save refuses an https endpoint with userinfo", () => {
  const store = new MemoryRadioStore();
  store.saveCloud(CLOUD);
  const setup = new SetupWindow(AP_PASSWORD);
  setup.openFromHold(0);

  const saved = setup.save(
    {
      ...WIFI,
      endpoint: "https://user:pass@example.supabase.co/functions/v1/radio-audio",
      token: CLOUD.token,
      apPassword: AP_PASSWORD,
      now: 500,
    },
    store,
  );

  assert.equal(saved, false);
  assert.deepEqual(store.loadCloud(), CLOUD);
});

test("setup save inside a held window stores settings across a restart", () => {
  const store = new MemoryRadioStore();
  const setup = new SetupWindow(AP_PASSWORD);
  setup.openFromHold(0);

  const saved = setup.save({ ...WIFI, ...CLOUD, apPassword: AP_PASSWORD, now: 500 }, store);
  assert.equal(saved, true);

  const restarted = new MemoryRadioStore();
  restarted.saveWifi(store.loadWifi() ?? { ssid: "", password: "" });
  const cloud = store.loadCloud();
  if (cloud !== null) restarted.saveCloud(cloud);

  assert.deepEqual(restarted.loadWifi(), WIFI);
  assert.deepEqual(restarted.loadCloud(), CLOUD);
});
