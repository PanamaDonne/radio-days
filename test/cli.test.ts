import assert from "node:assert/strict";
import test from "node:test";

import { parseRadioArgs, reportedFailure } from "../src/cli.ts";
import { SV } from "../src/swedish.ts";

test("the radio has no live flag", () => {
  assert.equal(parseRadioArgs([]).audioDevice, null);
  assert.equal(parseRadioArgs(["--audio-device", "plughw:1,0"]).audioDevice, "plughw:1,0");
  assert.throws(() => parseRadioArgs(["--live"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, SV.unknownArg);
    return true;
  });
});

test("unknown arguments and an empty audio device are errors", () => {
  assert.throws(() => parseRadioArgs(["--liv"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, SV.unknownArg);
    return true;
  });
  assert.throws(() => parseRadioArgs(["--live=1"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, SV.unknownArg);
    return true;
  });
  assert.throws(() => parseRadioArgs(["--audio-device", ""]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, SV.audioMissing);
    return true;
  });
});

test("a bad argument is reported as that fixed line", () => {
  assert.equal(reportedFailure(new Error(SV.unknownArg)), SV.unknownArg);
  assert.equal(reportedFailure(new Error(SV.audioMissing)), SV.audioMissing);
  assert.equal(reportedFailure(new Error("fake-key")), SV.failed);
});
