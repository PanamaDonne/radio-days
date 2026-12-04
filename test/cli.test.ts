import assert from "node:assert/strict";
import test from "node:test";

import { parseRadioArgs, reportedFailure } from "../src/cli.ts";
import { EN } from "../src/messages.ts";

test("the radio has no live flag", () => {
  assert.equal(parseRadioArgs([]).audioDevice, null);
  assert.equal(parseRadioArgs([]).server, false);
  assert.equal(parseRadioArgs(["--server"]).server, true);
  assert.equal(parseRadioArgs(["--audio-device", "plughw:1,0"]).audioDevice, "plughw:1,0");
  assert.throws(() => parseRadioArgs(["--live"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.unknownArg);
    return true;
  });
});

test("unknown arguments and an empty audio device are errors", () => {
  assert.throws(() => parseRadioArgs(["--liv"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.unknownArg);
    return true;
  });
  assert.throws(() => parseRadioArgs(["--live=1"]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.unknownArg);
    return true;
  });
  assert.throws(() => parseRadioArgs(["--audio-device", ""]), (error: unknown) => {
    assert.ok(error instanceof Error);
    assert.equal(error.message, EN.audioMissing);
    return true;
  });
});

test("a bad argument is reported as that fixed line", () => {
  assert.equal(reportedFailure(new Error(EN.memoryRemote)), EN.memoryRemote);
  assert.equal(reportedFailure(new Error(EN.memoryFailed)), EN.memoryFailed);
  assert.equal(reportedFailure(new Error("postgres://radio:secret-db@8.8.8.8/radio_days")), EN.failed);
  assert.equal(reportedFailure(new Error(EN.unknownArg)), EN.unknownArg);
  assert.equal(reportedFailure(new Error(EN.wakeCutoff)), EN.wakeCutoff);
  assert.equal(reportedFailure(new Error("0.82")), EN.failed);
  assert.equal(reportedFailure(new Error(EN.audioMissing)), EN.audioMissing);
  assert.equal(reportedFailure(new Error(EN.serverUnreachable)), EN.serverUnreachable);
  assert.equal(reportedFailure(new Error("fake-key")), EN.failed);
});
