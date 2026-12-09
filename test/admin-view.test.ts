import assert from "node:assert/strict";
import test from "node:test";

import { nextAdminView } from "../src/admin/view.ts";

test("a refused admin response keeps the signed-in page", () => {
  const current = { signedIn: true, login: "person@example.com", csrf: "csrf", memories: [{ id: "mem_1", text: "tea" }] };
  const errorBody = { error: "The request was refused." };
  const refused = nextAdminView(current, errorBody);
  assert.equal(refused.signedIn, true);
  assert.equal(refused.login, "person@example.com");
  assert.deepEqual(refused.memories, current.memories);

  const signedOutBody = { signedIn: false, csrf: "next" };
  const signedOut = nextAdminView(current, signedOutBody);
  assert.equal(signedOut.signedIn, false);
  assert.equal(signedOut.csrf, "next");
});
