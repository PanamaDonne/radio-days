import assert from "node:assert/strict";
import test from "node:test";

import { EN } from "../src/messages.ts";
import { spokenPlainText } from "../src/spoken-text.ts";

test("spoken text drops markdown, links, and list markers", () => {
  assert.equal(spokenPlainText("**Klockan** är tre."), "Klockan är tre.");
  assert.equal(spokenPlainText("Se [svaret](https://example.com/path)."), "Se svaret.");
  assert.equal(spokenPlainText("- första\n- andra"), "första andra");
  assert.equal(spokenPlainText("1. ett\n2. två"), "ett två");
  assert.equal(spokenPlainText("Läs https://example.com nu."), "Läs nu.");
});

test("the honest error fallback is a short English sentence", () => {
  assert.equal(EN.failed, "The conversation could not be finished.");
  assert.equal(EN.listening, "Listening.");
  assert.equal(EN.pressTheButton, "Press the button.");
  assert.equal(EN.tokenCap, "This conversation has reached its limit.");
});
