import assert from "node:assert/strict";
import test from "node:test";

import { isHostileText, textContainsSecret } from "../src/music/plain-text.ts";

test("a secret matches any length and any case", () => {
  assert.equal(textContainsSecret("SECRET-DB", ["secret-db"]), true);
  assert.equal(textContainsSecret("Band tok1234", ["tok1234"]), true);
  assert.equal(textContainsSecret("Björk", ["secret-db", "tok1234"]), false);
  assert.equal(textContainsSecret("Björk", ["", "   "]), false);
});

test("a key marker needs a token boundary and a hyphenated title does not match it", () => {
  assert.equal(isHostileText("sk-abc123"), true);
  assert.equal(isHostileText("note sk-abc123"), true);
  assert.equal(isHostileText("Mask-Off"), false);
  assert.equal(isHostileText("System of a Down"), false);
});
