import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import test from "node:test";

import {
  captureArgs,
  captureCommand,
  isSilence,
  playbackArgs,
  playbackFileCommand,
  rms,
  whenProcessExits,
} from "../src/audio.ts";
import { scalePcm } from "../src/loudness.ts";
import { EN } from "../src/messages.ts";

test("only the audio device changes between the home server and the radio", () => {
  const desk = captureArgs("default");
  const radio = captureArgs("plughw:1,0");

  assert.deepEqual(
    desk.filter((part) => part !== "default"),
    radio.filter((part) => part !== "plughw:1,0"),
  );
  assert.equal(desk.includes("default"), true);
  assert.equal(radio.includes("plughw:1,0"), true);
  assert.equal(playbackArgs("default", 22050).includes("22050"), true);
  assert.equal(playbackArgs("plughw:1,0", 22050).includes("plughw:1,0"), true);
});

test("the Mac captures 16 kHz mono from CoreAudio and plays on its speaker", () => {
  const desk = captureCommand("darwin", "default");
  const named = captureCommand("darwin", "Built-in Microphone");
  const format = ["-t", "raw", "-r", "16000", "-c", "1", "-b", "16", "-e", "signed-integer", "-L", "-"];
  assert.equal(desk.command, "sox");
  assert.deepEqual(desk.args.slice(0, 4), ["-q", "-t", "coreaudio", "default"]);
  assert.deepEqual(desk.args.slice(4), format);
  assert.ok(desk.args.indexOf("default") < desk.args.indexOf("16000"));
  assert.equal(named.command, "sox");
  assert.equal(named.args.includes("Built-in Microphone"), true);
  assert.ok(named.args.indexOf("Built-in Microphone") < named.args.indexOf("16000"));
  assert.deepEqual(
    named.args.filter((part) => part !== "Built-in Microphone"),
    captureCommand("darwin", "Other Mic").args.filter((part) => part !== "Other Mic"),
  );
  assert.equal(captureCommand("linux", "default").command, "arecord");
  const filed = playbackFileCommand("darwin", "default", 22050, "/tmp/radio-days-speech.raw");
  assert.equal(filed.command, "play");
  assert.equal(filed.args.includes("22050"), true);
  assert.equal(filed.args.at(-1), "/tmp/radio-days-speech.raw");
  assert.equal(filed.args.includes("-"), false);
  assert.equal(playbackFileCommand("darwin", "Built-in Microphone", 22050, "/tmp/radio-days-speech.raw").args.at(-1), "Built-in Microphone");
  assert.equal(playbackFileCommand("linux", "default", 22050, "/tmp/radio-days-speech.raw").command, "aplay");
});

test("a lower volume scales the spoken samples", () => {
  const pcm = Buffer.alloc(4);
  pcm.writeInt16LE(2_000, 0);
  pcm.writeInt16LE(-2_000, 2);
  const half = scalePcm(pcm, 50);
  assert.equal(half.readInt16LE(0), 1_000);
  assert.equal(half.readInt16LE(2), -1_000);
  assert.equal(scalePcm(pcm, 100).readInt16LE(0), 2_000);
});

test("a player that exits is the audio line and does not crash", async () => {
  const child = spawn(process.execPath, ["-e", "process.exit(1)"]);
  await assert.rejects(whenProcessExits(child), { message: EN.audioMissing });
});

test("an intentional playback stop is not treated as a missing audio device", async () => {
  const child = spawn(process.execPath, ["-e", "setTimeout(() => process.exit(1), 50)"]);
  const stopped = whenProcessExits(child, () => true);
  child.kill("SIGTERM");
  await stopped;
});

test("silence is a low signal and a raised frame is not", () => {
  const quiet = Buffer.alloc(32);
  const loud = Buffer.alloc(32);
  loud.writeInt16LE(8_000, 0);

  assert.equal(rms(quiet), 0);
  assert.equal(isSilence(quiet, 500), true);
  assert.equal(isSilence(loud, 500), false);
});
