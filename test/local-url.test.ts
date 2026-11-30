import assert from "node:assert/strict";
import test from "node:test";

import { isLocalBindHost, isLocalModelBaseUrl, isLocalWebSocketUrl } from "../src/local-url.ts";

test("a model server on loopback or the home LAN is allowed", () => {
  for (const baseUrl of [
    "http://127.0.0.1:11434/v1",
    "http://127.0.0.2:8080",
    "https://127.0.0.1:11434/v1",
    "http://localhost:11434/v1",
    "http://LOCALHOST:11434/v1",
    "http://[::1]:11434/v1",
    "http://192.168.1.20:11434/v1",
    "http://10.1.2.3:8080/v1",
    "http://172.16.0.2:11434/v1",
    "http://172.31.255.255:11434/v1",
    "https://192.168.0.10:11434/v1",
    "http://radio-days.local:11434/v1",
    "http://homeserver.local:11434/v1",
    "http://[fd00::1]:11434/v1",
    "http://[fc00::1]:11434/v1",
    "http://[::ffff:192.168.1.20]:11434/v1",
    "http://[::ffff:7f00:1]:11434/v1",
  ]) {
    assert.equal(isLocalModelBaseUrl(baseUrl), true, baseUrl);
  }
});

test("the house server accepts only a local WebSocket address", () => {
  for (const value of [
    "ws://127.0.0.1:8097",
    "ws://localhost:8097",
    "wss://192.168.1.20:8097",
    "ws://radio-days.local:8097",
    "ws://[::1]:8097",
  ]) {
    assert.equal(isLocalWebSocketUrl(value), true, value);
  }
  for (const value of [
    "ws://8.8.8.8:8097",
    "wss://chat.example",
    "ws://169.254.169.254:8097",
    "http://127.0.0.1:8097",
    "ws://user@127.0.0.1:8097",
    "ws://0.0.0.0:8097",
  ]) {
    assert.equal(isLocalWebSocketUrl(value), false, value);
  }
  assert.equal(isLocalBindHost("127.0.0.1"), true);
  assert.equal(isLocalBindHost("radio-days.local"), true);
  assert.equal(isLocalBindHost("0.0.0.0"), false);
  assert.equal(isLocalBindHost("8.8.8.8"), false);
});

test("an https cloud URL or a public IP is refused", () => {
  for (const baseUrl of [
    "https://chat.example/v1",
    "https://api.example.com/v1",
    "http://chat.example/v1",
    "http://8.8.8.8:11434/v1",
    "http://1.1.1.1/v1",
    "https://203.0.113.10/v1",
    "http://172.15.255.255/v1",
    "http://172.32.0.1/v1",
    "http://100.64.1.1/v1",
    "http://11.0.0.1/v1",
    "http://[2001:db8::1]/v1",
    "https://[2001:4860:4860::8888]/v1",
    "http://[::ffff:8.8.8.8]/v1",
    "http://localhost.example.com/v1",
    "http://example.local.evil.com/v1",
    "http://evillocal/v1",
    "http://169.254.169.254/v1",
    "https://169.254.169.254/v1",
    "http://169.254.0.1/v1",
    "http://169.254.12.1:11434/v1",
    "http://169.255.0.1/v1",
    "http://[::ffff:169.254.169.254]/v1",
    "http://[fe80::1]/v1",
    "http://[fe00::1]/v1",
    "http://[fb00::1]/v1",
    "http://192.169.0.1/v1",
    "http://126.0.0.1/v1",
    "http://128.0.0.1/v1",
    "http://9.255.255.255/v1",
    "http://user@127.0.0.1:11434/v1",
    "ftp://127.0.0.1/v1",
    "http://user:secret@127.0.0.1:11434/v1",
    "http://0.0.0.0:11434/v1",
    "",
    "not a url",
  ]) {
    assert.equal(isLocalModelBaseUrl(baseUrl), false, baseUrl);
  }
});
