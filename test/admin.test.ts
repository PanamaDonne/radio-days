import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { WebSocket as WsClient } from "ws";

import { adminBindAllowed, adminRequestAllowed } from "../src/admin/bind.ts";
import { hashPairingKey, presentedKeyMatches } from "../src/admin/crypto.ts";
import { ADMIN } from "../src/admin/errors.ts";
import { createAdminRuntime, handleAdmin, type AdminRuntime } from "../src/admin/handle.ts";
import { createAdminAppServer, handleDelete, handleGet, handlePost, listenAdmin, setAdminRuntime } from "../src/admin/http.ts";
import { serveProxiesAdmin } from "../src/admin/identity.ts";
import { SESSION_TTL_MS } from "../src/admin/session.ts";
import { emptyState } from "../src/admin/state.ts";
import { housePairingForServer, loadAdminState, saveAdminState } from "../src/admin/store.ts";
import { envForTailscale } from "../src/admin/tailscale.ts";
import { admitHouseClient, startHouseServer } from "../src/house-server.ts";
import { DELETE, GET, POST } from "../admin/app/api/admin/route.ts";

const WIFI_PASSWORD = "wifi-password";
const PAIRING_KEY = "pairing-key";
const CALENDAR_TOKEN = "calendar-token";
const DATA_KEY = Buffer.alloc(32, 7);

test("the admin route delegates to the admin handlers", () => {
  assert.equal(GET, handleGet);
  assert.equal(POST, handlePost);
  assert.equal(DELETE, handleDelete);
});

test("the admin bind allows only loopback and Tailscale, and refuses Funnel", () => {
  for (const host of ["127.0.0.1", "127.1.2.3", "localhost", "::1", "[::1]", "100.64.0.1", "100.127.255.255", "fd7a:115c:a1e0::1"]) {
    assert.equal(adminBindAllowed(host, false), true, host);
  }
  for (const host of ["0.0.0.0", "::", "[::]", "10.1.2.3", "192.168.1.1", "172.16.0.1", "172.31.255.255", "8.8.8.8", "100.63.255.255", "100.128.0.1", "fd7a:115c:a1e1::1", "radio-days.local", "example.com", ""]) {
    assert.equal(adminBindAllowed(host, false), false, host);
    assert.throws(() => {
      if (!adminBindAllowed(host, false)) throw new Error(ADMIN.bind);
    }, (error: unknown) => {
      assert.ok(error instanceof Error);
      assert.equal(error.message, ADMIN.bind);
      if (host.length > 0) assert.equal(error.message.includes(host), false);
      return true;
    });
  }
  assert.equal(adminBindAllowed("127.0.0.1", true), false);
});

test("serve status accepts a loopback proxy and refuses Funnel on that route", () => {
  const proxied = {
    Web: { "radio.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } } },
    AllowFunnel: { "radio.example.ts.net:443": false },
  };
  assert.deepEqual(serveProxiesAdmin(proxied, 4317), { proxied: true, funnel: false });
  assert.deepEqual(serveProxiesAdmin({ ...proxied, AllowFunnel: { "radio.example.ts.net:443": true } }, 4317), {
    proxied: true,
    funnel: true,
  });
  const foreground = {
    Foreground: {
      fg: { Web: { "localhost:443": { Handlers: [{ Proxy: "http://localhost:4317/" }] } } },
    },
  };
  assert.deepEqual(serveProxiesAdmin(foreground, 4317), { proxied: true, funnel: false });
  assert.deepEqual(
    serveProxiesAdmin({ Web: { "lan:80": { Handlers: { "/": { Proxy: "http://192.168.1.2:4317" } } } } }, 4317),
    { proxied: false, funnel: false },
  );
  assert.equal(
    serveProxiesAdmin(
      {
        Web: {
          "ok:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } },
          "other:8443": { Handlers: { "/": { Proxy: "http://127.0.0.1:9" } } },
        },
        AllowFunnel: { "other:8443": true },
      },
      4317,
    ).funnel,
    false,
  );
});

test("a tailnet peer is identified only by whois, and other peers are refused", async () => {
  let whoisCalls = 0;
  const rt = runtime({
    whois: async () => {
      whoisCalls += 1;
      return { Node: { Tags: [] }, UserProfile: { LoginName: "allowed@example.com" } };
    },
  });
  const signed = await signIn(rt, "100.64.4.4", { "tailscale-user-login": "intruder@example.com" });
  assert.equal(signed.status, 200);
  assert.equal(signed.body.login, "allowed@example.com");
  assert.equal(whoisCalls, 1);

  const tagged = runtime({
    whois: async () => ({ Node: { Tags: ["tag:server"] }, UserProfile: { LoginName: "allowed@example.com" } }),
  });
  const taggedIn = await signIn(tagged, "100.64.4.4");
  assert.equal(taggedIn.status, 403);
  assert.equal(taggedIn.body.error, ADMIN.signIn);

  let lanWhois = 0;
  const lan = runtime({
    whois: async () => {
      lanWhois += 1;
      return { UserProfile: { LoginName: "allowed@example.com" } };
    },
  });
  const lanIn = await signIn(lan, "192.168.1.20", { "tailscale-user-login": "allowed@example.com" });
  assert.equal(lanIn.status, 403);
  assert.equal(lanIn.body.error, ADMIN.signIn);
  assert.equal(lanWhois, 0);

  const empty = runtime({ allowlist: "" });
  const emptyIn = await signIn(empty, "100.64.4.4");
  assert.equal(emptyIn.status, 403);

  const tags = runtime({ allowlist: "tag:server, person" });
  const tagIn = await signIn(tags, "100.64.4.4");
  assert.equal(tagIn.status, 403);
});

test("loopback sign-in needs serve proof and ignores a header on its own", async () => {
  const open = runtime();
  const signed = await signIn(open, "127.0.0.1");
  assert.equal(signed.status, 200);
  assert.match(signed.sessionCookie, /HttpOnly/);
  assert.match(signed.sessionCookie, /SameSite=Strict/);

  const alone = runtime({ serve: async () => ({}) });
  const refused = await signIn(alone, "::1", { "tailscale-user-login": "allowed@example.com" });
  assert.equal(refused.status, 403);
  assert.equal(refused.body.error, ADMIN.signIn);

  const funnel = runtime({
    serve: async () => ({
      Web: { "radio.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } } },
      AllowFunnel: { "radio.example.ts.net:443": true },
    }),
  });
  const funnelIn = await signIn(funnel, "127.0.0.1");
  assert.equal(funnelIn.status, 403);

  const flagged = runtime();
  const flaggedIn = await signIn(flagged, "127.0.0.1", {
    "tailscale-user-login": "allowed@example.com",
    "tailscale-funnel-request": "true",
  });
  assert.equal(flaggedIn.status, 403);
  const configured = runtime({ funnel: true });
  const configuredIn = await signIn(configured, "127.0.0.1");
  assert.equal(configuredIn.status, 403);

  const missing = runtime();
  const noHeader = await signIn(missing, "127.0.0.1", { "tailscale-user-login": "" });
  assert.equal(noHeader.status, 403);
});

test("sign-in and later changes require the CSRF token, and sessions expire", async () => {
  let now = 1_000;
  const rt = runtime({ now: () => now });
  const opened = await handleAdmin({ method: "GET", peerAddress: "127.0.0.1", headers: { host: "127.0.0.1" }, rawBody: "" }, rt);
  const openedBody = asRecord(opened.body);
  const noToken = await handleAdmin(
    {
      method: "POST",
      peerAddress: "127.0.0.1",
      headers: { host: "127.0.0.1", "tailscale-user-login": "allowed@example.com" },
      rawBody: JSON.stringify({ action: "sign-in" }),
    },
    rt,
  );
  assert.equal(noToken.status, 403);
  assert.equal(noToken.body && asRecord(noToken.body).error, ADMIN.refused);

  const signed = await signIn(rt);
  assert.equal(signed.body.autonomy, false);
  const wrong = await post(rt, signed, { action: "save-memory", text: "tea" }, "not-the-token");
  assert.equal(wrong.status, 403);
  assert.equal(asRecord(wrong.body).error, ADMIN.refused);
  assert.deepEqual((await read(rt, signed)).memories, []);
  const saved = await post(rt, signed, { action: "save-memory", text: "tea" });
  assert.equal(saved.status, 200);
  assert.equal(asRecord(saved.body).memories?.[0]?.text, "tea");

  now = 1_000 + SESSION_TTL_MS;
  const expired = await post(rt, signed, { action: "save-memory", text: "later" });
  assert.equal(expired.status, 401);
  assert.equal(asRecord(expired.body).error, ADMIN.session);
  assert.equal(JSON.stringify(expired.body).includes("later"), false);
  assert.equal(openedBody.signedIn, false);
});

test("secrets stay out of responses and the encrypted file, and cloud fallback is refused", async () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-admin-"));
  const rt = runtime({ dir });
  const signed = await signIn(rt);
  const wifi = await post(rt, signed, { action: "save-wifi", ssid: "Home", password: WIFI_PASSWORD });
  const pairing = await post(rt, signed, { action: "save-pairing", pairingKey: PAIRING_KEY });
  const calendar = await post(rt, signed, { action: "save-calendar", token: CALENDAR_TOKEN });
  const dumped = [wifi, pairing, calendar].map((response) => JSON.stringify(response)).join("\n");
  assert.equal(dumped.includes(WIFI_PASSWORD), false);
  assert.equal(dumped.includes(PAIRING_KEY), false);
  assert.equal(dumped.includes(CALENDAR_TOKEN), false);
  assert.equal(asRecord(wifi.body).wifi?.passwordSet, true);
  assert.equal(asRecord(pairing.body).pairingKeySet, true);
  assert.equal(asRecord(calendar.body).calendarConfigured, true);
  const raw = readFileSync(join(dir, "admin-state.bin"));
  assert.equal(raw.includes(Buffer.from(WIFI_PASSWORD)), false);
  assert.equal(raw.includes(Buffer.from(PAIRING_KEY)), false);
  assert.equal(raw.includes(Buffer.from(CALENDAR_TOKEN)), false);
  const stored = loadAdminState(dir, DATA_KEY);
  assert.equal(stored.wifiPassword, WIFI_PASSWORD);
  assert.equal(presentedKeyMatches(PAIRING_KEY, stored.pairingKeyHash), true);
  const rotated = await post(rt, signed, { action: "save-pairing", pairingKey: "pairing-key-next" });
  assert.equal(rotated.status, 200);
  const nextHash = loadAdminState(dir, DATA_KEY).pairingKeyHash;
  assert.equal(presentedKeyMatches(PAIRING_KEY, nextHash), false);
  assert.equal(presentedKeyMatches("pairing-key-next", nextHash), true);
  assert.equal(JSON.stringify(rotated).includes("pairing-key-next"), false);

  const before = loadAdminState(dir, DATA_KEY).wifiSsid;
  const cloud = await post(rt, signed, { action: "save-wifi", ssid: "Other", password: "next-password", cloudFallback: true });
  const nested = await post(rt, signed, { action: "save-memory", text: "nope", meta: { cloud_fallback: true } });
  assert.equal(cloud.status, 400);
  assert.equal(asRecord(cloud.body).error, ADMIN.cloud);
  assert.equal(nested.status, 400);
  assert.equal(loadAdminState(dir, DATA_KEY).wifiSsid, before);
  assert.equal(JSON.stringify(loadAdminState(dir, DATA_KEY)).includes("cloudFallback"), false);
  assert.equal(JSON.stringify(loadAdminState(dir, DATA_KEY)).includes("cloud_fallback"), false);
  assert.equal(JSON.stringify(cloud.body).includes("next-password"), false);
});

test("the calendar connection stays on the home network and out of the response", async () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-admin-"));
  const rt = runtime({ dir });
  const signed = await signIn(rt);
  const home = "http://127.0.0.1:8099/calendar";
  const saved = await post(rt, signed, { action: "save-calendar", token: CALENDAR_TOKEN, url: home });
  assert.equal(saved.status, 200);
  const view = asRecord(saved.body);
  assert.equal(view.calendarConfigured, true);
  assert.equal(view.calendarAddressSet, true);
  assert.equal(JSON.stringify(saved.body).includes(CALENDAR_TOKEN), false);
  assert.equal(loadAdminState(dir, DATA_KEY).calendarUrl, home);
  assert.equal(loadAdminState(dir, DATA_KEY).calendarToken, CALENDAR_TOKEN);

  const remote = await post(rt, signed, { action: "save-calendar", token: "next-calendar-token", url: "https://calendar.google.com/cal" });
  assert.equal(remote.status, 400);
  assert.equal(asRecord(remote.body).error, ADMIN.calendar);
  assert.equal(loadAdminState(dir, DATA_KEY).calendarUrl, home);
  assert.equal(loadAdminState(dir, DATA_KEY).calendarToken, CALENDAR_TOKEN);
  assert.equal(JSON.stringify(remote.body).includes("calendar.google.com"), false);
  assert.equal(JSON.stringify(remote.body).includes("next-calendar-token"), false);

  const cloud = await post(rt, signed, { action: "save-calendar", token: CALENDAR_TOKEN, url: home, cloudFallback: true });
  assert.equal(cloud.status, 400);
  assert.equal(asRecord(cloud.body).error, ADMIN.cloud);
});

test("memory, habits, watches, reminders, stations, and quiet hours follow the admin rules", async () => {
  const rt = runtime();
  const signed = await signIn(rt);
  const created = await post(rt, signed, { action: "save-memory", text: "likes tea" });
  const memoryId = asRecord(created.body).memories?.[0]?.id ?? "";
  const edited = await post(rt, signed, { action: "save-memory", id: memoryId, text: "likes coffee" });
  assert.equal(asRecord(edited.body).memories?.[0]?.text, "likes coffee");
  const removed = await post(rt, signed, { action: "delete-memory", id: memoryId });
  assert.deepEqual(asRecord(removed.body).memories, []);

  const denied = await post(rt, signed, { action: "save-habit", text: "tea at eight", consent: false });
  assert.equal(denied.status, 400);
  assert.equal(asRecord(denied.body).error, ADMIN.habit);
  assert.deepEqual((await read(rt, signed)).habits, []);
  const habit = await post(rt, signed, { action: "save-habit", text: "tea at eight", consent: true });
  assert.equal(asRecord(habit.body).habits?.[0]?.text, "tea at eight");
  const off = await post(rt, signed, { action: "set-autonomy", enabled: false });
  assert.equal(asRecord(off.body).autonomy, false);
  const on = await post(rt, signed, { action: "set-autonomy", enabled: true });
  assert.equal(asRecord(on.body).autonomy, true);

  const watch = await post(rt, signed, { action: "save-watch", text: "tell me when it rains" });
  const watchId = asRecord(watch.body).watches?.[0]?.id ?? "";
  const watches = await post(rt, signed, { action: "delete-watch", id: watchId });
  assert.deepEqual(asRecord(watches.body).watches, []);

  const reminder = await post(rt, signed, { action: "save-reminder", text: "bins" });
  assert.equal(asRecord(reminder.body).reminders?.[0]?.urgent, false);
  const urgent = await post(rt, signed, { action: "save-reminder", text: "leave now", urgent: true });
  assert.equal(asRecord(urgent.body).reminders?.some((item) => item.urgent), true);
  const quietReminder = await post(rt, signed, { action: "save-reminder", text: "22:00" });
  assert.equal(quietReminder.status, 200);

  for (const time of ["22:00", "06:59"]) {
    const refused = await post(rt, signed, { action: "save-broadcast", morning: time, evening: "21:00" });
    assert.equal(refused.status, 400, time);
    assert.equal(asRecord(refused.body).error, ADMIN.quiet);
    assert.equal((await read(rt, signed)).morningBroadcast ?? null, null);
  }
  const allowed = await post(rt, signed, { action: "save-broadcast", morning: "07:00", evening: "21:59" });
  assert.equal(allowed.status, 200);
  assert.equal(asRecord(allowed.body).morningBroadcast, "07:00");
  assert.equal(asRecord(allowed.body).eveningBroadcast, "21:59");

  const badStation = await post(rt, signed, { action: "save-station", name: "P1", url: "http://user:pass@example.com/stream" });
  assert.equal(badStation.status, 400);
  assert.equal(asRecord(badStation.body).error, ADMIN.station);
  const ftp = await post(rt, signed, { action: "save-station", name: "P1", url: "ftp://example.com/stream" });
  assert.equal(ftp.status, 400);
  const station = await post(rt, signed, { action: "save-station", name: "P1", url: "https://example.com/stream" });
  assert.equal(asRecord(station.body).stations?.[0]?.url, "https://example.com/stream");
  const stationId = asRecord(station.body).stations?.[0]?.id ?? "";
  const gone = await post(rt, signed, { action: "delete-station", id: stationId });
  assert.deepEqual(asRecord(gone.body).stations, []);
});

test("a station on the house network cannot be saved", async () => {
  const rt = runtime({ lookupStation: async () => ["192.168.1.20", "203.0.113.10"] });
  const signed = await signIn(rt);
  const named = await post(rt, signed, { action: "save-station", name: "Jazz", url: "https://jazz.example/stream" });
  assert.equal(named.status, 400);
  assert.equal(asRecord(named.body).error, ADMIN.station);
  assert.deepEqual((await read(rt, signed)).stations, []);
  for (const url of [
    "http://127.0.0.1/admin",
    "http://10.1.1.1/admin",
    "http://192.168.1.1/admin",
    "http://169.254.169.254/latest",
    "http://[::1]/admin",
    "http://[fe80::1]/admin",
    "http://radio.local/stream",
    "http://0.0.0.0/",
    "http://0/",
    "http://[::ffff:0:0]/",
    "http://[::]/",
    "http://[::7f00:1]/",
  ]) {
    const refused = await post(rt, signed, { action: "save-station", name: "Jazz", url });
    assert.equal(refused.status, 400, url);
    assert.equal(asRecord(refused.body).error, ADMIN.station, url);
  }
});

test("the admin does not persist without a data key", async () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-admin-nokey-"));
  const rt = runtime({ dir, key: null });
  const signed = await signIn(rt);
  const saved = await post(rt, signed, { action: "save-memory", text: "secret-memory" });
  assert.equal(saved.status, 400);
  assert.equal(asRecord(saved.body).error, ADMIN.dataKey);
  assert.equal(existsSync(join(dir, "admin-state.bin")), false);
  assert.equal(JSON.stringify(saved.body).includes("secret-memory"), false);
});

test("the admin http server uses the socket peer and refuses a spoofed header", async () => {
  let whoisCalls = 0;
  const rt = runtime({
    whois: async () => {
      whoisCalls += 1;
      return { UserProfile: { LoginName: "allowed@example.com" } };
    },
    serve: async () => ({}),
  });
  let pages = 0;
  const server = createAdminAppServer(rt, (_req, res) => {
    pages += 1;
    res.statusCode = 200;
    res.end("page");
  });
  const port = await listenAdmin(server, "127.0.0.1", 0, false);
  try {
    const opened = await sendHttp(port, "GET", {});
    const csrf = asRecord(JSON.parse(opened.body) as unknown).csrf ?? "";
    const csrfCookie = opened.cookies.find((cookie) => cookie.startsWith("radio_days_csrf="))?.split(";")[0] ?? "";
    const response = await sendHttp(
      port,
      "POST",
      {
        "content-type": "application/json",
        cookie: csrfCookie,
        "x-csrf-token": csrf,
        "x-radio-days-peer": "100.64.0.1",
        "tailscale-user-login": "allowed@example.com",
      },
      JSON.stringify({ action: "sign-in" }),
    );
    assert.equal(response.status, 403);
    assert.equal(response.body.includes(ADMIN.signIn), true);
    assert.equal(whoisCalls, 0);
    assert.match(opened.cookies.join("\n"), /SameSite=Strict/);
    const page = await sendHttp(port, "GET", {}, undefined, "/");
    assert.equal(pages, 1);
    assert.equal(page.status, 200);
    assert.equal(page.body, "page");
  } finally {
    server.close();
  }
  await assert.rejects(listenAdmin(server, "0.0.0.0", 0, false), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, ADMIN.bind);
    return true;
  });
  assert.equal(server.listening, false);
});

test("an admin pairing hash revokes the previous key and an unset hash keeps the bench path", async () => {
  const hash = hashPairingKey("current-key");
  assert.equal(presentedKeyMatches("current-key", hash), true);
  assert.equal(presentedKeyMatches("old-key", hash), false);
  assert.equal(
    admitHouseClient({
      origin: undefined,
      pairingKey: "old-key",
      expectedKey: "old-key",
      pairingKeyHash: hash,
      remoteAddress: "127.0.0.1",
    }),
    false,
  );
  assert.equal(
    admitHouseClient({
      origin: "http://127.0.0.1:3000",
      pairingKey: undefined,
      expectedKey: "",
      remoteAddress: "127.0.0.1",
    }),
    true,
  );

  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: "old-key",
    pairingKeyHash: hash,
    transcribe: async () => "secret",
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 1 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    assert.equal(await outcome(server.url, { "x-radio-days-key": "old-key" }), "denied");
    assert.equal(await outcome(server.url, { "x-radio-days-key": "current-key" }), "open");
  } finally {
    await server.close();
  }

  const bench = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: "",
    transcribe: async () => "secret",
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 1 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    assert.equal(await outcome(bench.url, { Origin: "http://127.0.0.1:3000" }), "open");
  } finally {
    await bench.close();
  }
});

test("a rebound host cannot sign in, and origin must match the host", async () => {
  assert.equal(adminRequestAllowed("evil.example:4317", "http://evil.example:4317", []), false);
  assert.equal(adminRequestAllowed("127.0.0.1:4317", "http://evil.example:4317", []), false);
  assert.equal(adminRequestAllowed("127.0.0.1:4317", "http://127.0.0.1:4317", []), true);
  assert.equal(adminRequestAllowed("mac.tailnet.ts.net", "https://mac.tailnet.ts.net", ["mac.tailnet.ts.net"]), true);
  assert.equal(adminRequestAllowed("mac.tailnet.ts.net", "https://mac.tailnet.ts.net", []), false);

  const rt = runtime({ hosts: "mac.tailnet.ts.net" });
  const server = createAdminAppServer(rt, (_req, res) => {
    res.statusCode = 200;
    res.end("page");
  });
  const port = await listenAdmin(server, "127.0.0.1", 0, false);
  try {
    const opened = await sendHttp(port, "GET", { host: `127.0.0.1:${port}` });
    const csrf = asRecord(JSON.parse(opened.body) as unknown).csrf ?? "";
    const csrfCookie = opened.cookies.find((cookie) => cookie.startsWith("radio_days_csrf="))?.split(";")[0] ?? "";
    const headers = {
      "content-type": "application/json",
      cookie: csrfCookie,
      "x-csrf-token": csrf,
      "tailscale-user-login": "allowed@example.com",
    };
    const rebound = await sendHttp(
      port,
      "POST",
      { ...headers, host: `evil.example:${port}`, origin: `http://evil.example:${port}` },
      JSON.stringify({ action: "sign-in" }),
    );
    assert.equal(rebound.status, 403);
    assert.equal(rebound.body.includes("allowed@example.com"), false);
    const mismatched = await sendHttp(
      port,
      "POST",
      { ...headers, host: `127.0.0.1:${port}`, origin: "http://evil.example" },
      JSON.stringify({ action: "sign-in" }),
    );
    assert.equal(mismatched.status, 403);
    const named = await sendHttp(
      port,
      "POST",
      { ...headers, host: "mac.tailnet.ts.net", origin: "https://mac.tailnet.ts.net" },
      JSON.stringify({ action: "sign-in" }),
    );
    assert.equal(named.status, 200);
  } finally {
    server.close();
  }
});

test("a running house server drops a pairing key the admin has replaced", async () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-admin-rotate-"));
  const env: NodeJS.ProcessEnv = { RADIO_DAYS_ADMIN_DATA_KEY: DATA_KEY.toString("base64") };
  const first = emptyState();
  first.pairingKeyHash = hashPairingKey("current-key");
  saveAdminState(dir, DATA_KEY, first);
  const server = await startHouseServer({
    host: "127.0.0.1",
    port: 0,
    pairingKey: "old-key",
    pairingKeyHashForConnection: housePairingForServer(dir, env),
    transcribe: async () => "secret",
    complete: async () => ({ text: "no", calledModel: true, usedTokens: 1 }),
    speak: async () => ({ pcm: Buffer.from([1, 0]), sampleRateHz: 16_000 }),
  });
  try {
    assert.equal(await outcome(server.url, { "x-radio-days-key": "current-key" }), "open");
    assert.equal(await outcome(server.url, { "x-radio-days-key": "old-key" }), "denied");
    const rotated = emptyState();
    rotated.pairingKeyHash = hashPairingKey("next-key");
    saveAdminState(dir, DATA_KEY, rotated);
    assert.equal(await outcome(server.url, { "x-radio-days-key": "current-key" }), "denied");
    assert.equal(await outcome(server.url, { "x-radio-days-key": "next-key" }), "open");
  } finally {
    await server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a symlinked admin file is not written, and tailscale children get no secrets", () => {
  const dir = mkdtempSync(join(tmpdir(), "radio-days-admin-link-"));
  const outside = join(tmpdir(), "radio-days-admin-outside");
  writeFileSync(outside, "kept");
  symlinkSync(outside, join(dir, "admin-state.bin"));
  assert.throws(() => loadAdminState(dir, DATA_KEY), /symlink/);
  assert.equal(readFileSync(outside, "utf8"), "kept");
  rmSync(dir, { recursive: true, force: true });

  const child = envForTailscale({
    PATH: "/usr/bin",
    HOME: "/home/radio",
    RADIO_DAYS_ADMIN_DATA_KEY: "admin-data-key",
    RADIO_DAYS_API_KEY: "fake-key",
    RADIO_DAYS_ADMIN_ALLOWLIST: "person@example.com",
    RADIO_DAYS_DATABASE_URL: "postgres://radio:secret-db@127.0.0.1/radio_days",
  });
  assert.equal(child.PATH, "/usr/bin");
  assert.equal(child.HOME, "/home/radio");
  assert.equal(JSON.stringify(child).includes("admin-data-key"), false);
  assert.equal(JSON.stringify(child).includes("fake-key"), false);
  assert.equal(JSON.stringify(child).includes("person@example.com"), false);
  assert.equal(JSON.stringify(child).includes("secret-db"), false);
});

test("the web handlers call the same admin function", async () => {
  const rt = runtime({ serve: async () => ({}) });
  setAdminRuntime(rt);
  try {
    const response = await handlePost(
      new Request("http://127.0.0.1/api/admin", {
        method: "POST",
        headers: { "content-type": "application/json", "x-radio-days-peer": "100.64.0.1", "tailscale-user-login": "allowed@example.com" },
        body: JSON.stringify({ action: "sign-in", cloudFallback: true }),
      }),
    );
    const body = asRecord(await response.json());
    assert.equal(response.status, 400);
    assert.equal(body.error, ADMIN.cloud);
  } finally {
    setAdminRuntime(null);
  }
});

function runtime(options?: {
  dir?: string;
  key?: Buffer | null;
  allowlist?: string;
  now?: () => number;
  whois?: (peer: string) => Promise<unknown>;
  serve?: () => Promise<unknown>;
  funnel?: boolean;
  hosts?: string;
  lookupStation?: (hostname: string) => Promise<readonly string[]>;
}): AdminRuntime {
  const key = options?.key === undefined ? DATA_KEY : options.key;
  const env: NodeJS.ProcessEnv = {
    RADIO_DAYS_ADMIN_ALLOWLIST: options?.allowlist === undefined ? "allowed@example.com" : options.allowlist,
  };
  if (options?.hosts !== undefined) env.RADIO_DAYS_ADMIN_HOSTS = options.hosts;
  if (options?.funnel === true) env.RADIO_DAYS_ADMIN_FUNNEL = "1";
  if (key !== null) env.RADIO_DAYS_ADMIN_DATA_KEY = key.toString("base64");
  return createAdminRuntime({
    env,
    dataDir: options?.dir ?? mkdtempSync(join(tmpdir(), "radio-days-admin-")),
    adminPort: 4317,
    now: options?.now ?? (() => 1_000),
    whois:
      options?.whois ??
      (async () => ({ Node: { Tags: [] }, UserProfile: { LoginName: "allowed@example.com" } })),
    serveStatus:
      options?.serve ??
      (async () => ({
        Web: { "radio.example.ts.net:443": { Handlers: { "/": { Proxy: "http://127.0.0.1:4317" } } } },
      })),
    lookupStation: options?.lookupStation ?? (async () => ["203.0.113.10"]),
  });
}

async function signIn(
  rt: AdminRuntime,
  peer = "127.0.0.1",
  extra: Record<string, string> = { "tailscale-user-login": "allowed@example.com" },
): Promise<{ status: number; body: View; sessionCookie: string }> {
  const opened = await handleAdmin({ method: "GET", peerAddress: peer, headers: { host: "127.0.0.1" }, rawBody: "" }, rt);
  const csrf = asRecord(opened.body).csrf ?? "";
  const csrfCookie = opened.cookies.find((cookie) => cookie.startsWith("radio_days_csrf="))?.split(";")[0] ?? "";
  const signed = await handleAdmin(
    {
      method: "POST",
      peerAddress: peer,
      headers: { host: "127.0.0.1", cookie: csrfCookie, "x-csrf-token": csrf, ...extra },
      rawBody: JSON.stringify({ action: "sign-in" }),
    },
    rt,
  );
  return {
    status: signed.status,
    body: asRecord(signed.body),
    sessionCookie: signed.cookies.find((cookie) => cookie.startsWith("radio_days_session=")) ?? "",
  };
}

async function read(rt: AdminRuntime, signed: { sessionCookie: string }): Promise<View> {
  const response = await handleAdmin(
    {
      method: "GET",
      peerAddress: "127.0.0.1",
      headers: { host: "127.0.0.1", cookie: signed.sessionCookie.split(";")[0] ?? "" },
      rawBody: "",
    },
    rt,
  );
  return asRecord(response.body);
}

async function post(rt: AdminRuntime, signed: { sessionCookie: string; body: View }, body: unknown, csrf?: string) {
  const cookie = signed.sessionCookie.split(";")[0] ?? "";
  return handleAdmin(
    {
      method: "POST",
      peerAddress: "127.0.0.1",
      headers: {
        host: "127.0.0.1",
        cookie,
        "x-csrf-token": csrf ?? signed.body.csrf ?? "",
      },
      rawBody: JSON.stringify(body),
    },
    rt,
  );
}

type View = {
  signedIn?: boolean;
  csrf?: string;
  login?: string;
  error?: string;
  autonomy?: boolean;
  pairingKeySet?: boolean;
  calendarConfigured?: boolean;
  calendarAddressSet?: boolean;
  morningBroadcast?: string | null;
  eveningBroadcast?: string | null;
  wifi?: { ssid: string; passwordSet: boolean };
  memories?: { id: string; text: string }[];
  habits?: { id: string; text: string }[];
  watches?: { id: string; text: string }[];
  reminders?: { id: string; text: string; urgent: boolean }[];
  stations?: { id: string; name: string; url: string }[];
};

function asRecord(body: unknown): View {
  if (typeof body !== "object" || body === null) return {};
  return body as View;
}

function sendHttp(
  port: number,
  method: string,
  headers: Record<string, string>,
  body?: string,
  path = "/api/admin",
): Promise<{ status: number; body: string; cookies: string[] }> {
  return new Promise((resolve, reject) => {
    const req = httpRequest({ hostname: "127.0.0.1", port, path, method, headers }, (res: IncomingMessage) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(Buffer.from(chunk)));
      res.on("end", () => {
        const setCookie = res.headers["set-cookie"];
        resolve({
          status: res.statusCode ?? 0,
          body: Buffer.concat(chunks).toString("utf8"),
          cookies: setCookie === undefined ? [] : Array.isArray(setCookie) ? setCookie : [setCookie],
        });
      });
    });
    req.on("error", reject);
    if (body === undefined) req.end();
    else req.end(body);
  });
}

function outcome(url: string, headers: Record<string, string>): Promise<"open" | "denied"> {
  return new Promise((resolveOutcome) => {
    const socket = new WsClient(url, { headers });
    const timer = setTimeout(() => {
      socket.terminate();
      resolveOutcome("denied");
    }, 1_000);
    socket.once("open", () => {
      clearTimeout(timer);
      socket.close();
      resolveOutcome("open");
    });
    socket.once("unexpected-response", () => {
      clearTimeout(timer);
      socket.terminate();
      resolveOutcome("denied");
    });
    socket.once("error", () => {
      clearTimeout(timer);
      socket.terminate();
      resolveOutcome("denied");
    });
  });
}
