#!/usr/bin/env python3
"""Score Piper English clips with the wake worker's Hey Jarvis model.

Writes test/fixtures/ordinary-speech/measurement.json. Audio stays in memory
except the committed 16 kHz PCM clips.
"""

import importlib.util
import json
from datetime import date
from pathlib import Path

import numpy as np
from piper import PiperVoice
from piper.config import SynthesisConfig

ROOT = Path(__file__).resolve().parents[1]
VOICE = ROOT / "models" / "en_US-amy-medium.onnx"
OUT = ROOT / "test" / "fixtures" / "ordinary-speech"
SAMPLE_RATE = 16_000

ORDINARY = [
    ("pass-the-salt", "Can you pass the salt?"),
    ("what-time", "What time is it?"),
    ("hey-there", "Hey there, how are you?"),
    ("jarvis-character", "Jarvis is a character in a story."),
    ("play-the-radio", "Play the radio, please."),
    ("they-said-hey", "They said hey as they walked in."),
    ("close-the-window", "Close the window, it is cold."),
    ("dinner", "What is for dinner tonight?"),
    ("turn-that-down", "Turn that down a little."),
    ("the-train", "The train leaves at four."),
    ("keys", "I left my keys on the table."),
    ("read-the-list", "Could you read the list again?"),
]

WAKE_CONTROL = ("hey-jarvis", "Hey Jarvis. What time is it?")


def load_worker():
    path = Path(__file__).with_name("wake-worker.py")
    spec = importlib.util.spec_from_file_location("wake_worker", path)
    if spec is None or spec.loader is None:
        raise RuntimeError("wake worker missing")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def to_16k(chunks) -> bytes:
    pieces = []
    for chunk in chunks:
        audio = chunk.audio_int16_array
        if chunk.sample_rate == SAMPLE_RATE:
            pieces.append(audio)
            continue
        count = int(round(len(audio) * SAMPLE_RATE / chunk.sample_rate))
        if count < 1:
            continue
        old = np.linspace(0.0, 1.0, num=len(audio), endpoint=False)
        new = np.linspace(0.0, 1.0, num=count, endpoint=False)
        sampled = np.interp(new, old, audio.astype(np.float32))
        pieces.append(np.clip(sampled, -32768, 32767).astype(np.int16))
    if not pieces:
        return b""
    speech = np.concatenate(pieces)
    pad = np.zeros(int(0.3 * SAMPLE_RATE), dtype=np.int16)
    return np.concatenate([pad, speech, pad]).tobytes()


def score_pcm(worker, model, features, pcm: bytes) -> list[float]:
    model.reset()
    features.reset()
    return worker.probabilities(model, features, pcm)


def clip_record(clip_id: str, text: str, pcm: bytes, values: list[float], cutoff: float) -> dict:
    maximum = max(values) if values else 0.0
    return {
        "id": clip_id,
        "text": text,
        "samples": len(pcm) // 2,
        "seconds": round((len(pcm) // 2) / SAMPLE_RATE, 3),
        "maxProbability": round(maximum, 6),
        "woke": maximum > cutoff,
    }


def main() -> None:
    worker = load_worker()
    model, features = worker.load()
    cutoff = float(model.probability_cutoff)
    voice = PiperVoice.load(VOICE)
    config = SynthesisConfig(noise_scale=0.0, noise_w_scale=0.0, normalize_audio=True)
    OUT.mkdir(parents=True, exist_ok=True)

    def render(clip_id: str, text: str) -> dict:
        pcm = to_16k(voice.synthesize(text, syn_config=config))
        (OUT / f"{clip_id}.pcm").write_bytes(pcm)
        values = score_pcm(worker, model, features, pcm)
        return clip_record(clip_id, text, pcm, values, cutoff)

    ordinary = [render(clip_id, text) for clip_id, text in ORDINARY]
    control = render(*WAKE_CONTROL)
    total = round(sum(clip["seconds"] for clip in ordinary), 3)
    report = {
        "measuredOn": date.today().isoformat(),
        "engine": "pymicro-wakeword",
        "engineVersion": "2.5.0",
        "model": "hey_jarvis",
        "phrase": "Hey Jarvis",
        "cutoff": cutoff,
        "comparison": "probability > cutoff",
        "voice": "en_US-amy-medium",
        "sampleRateHz": SAMPLE_RATE,
        "ordinary": ordinary,
        "wakeControl": control,
        "clipCount": len(ordinary),
        "totalSeconds": total,
        "falseAlarms": sum(1 for clip in ordinary if clip["woke"]),
    }
    (OUT / "measurement.json").write_text(json.dumps(report, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: report[k] for k in ("measuredOn", "clipCount", "totalSeconds", "falseAlarms", "wakeControl")}, indent=2))


if __name__ == "__main__":
    main()
