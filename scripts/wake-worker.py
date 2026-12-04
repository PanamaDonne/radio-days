#!/usr/bin/env python3
"""microWakeWord Hey Jarvis. Audio stays in memory. The process never sees an API key."""

import base64
import json
import sys


def emit(payload):
    sys.stdout.write(json.dumps(payload) + "\n")
    sys.stdout.flush()


def fail(code):
    emit({"op": "error", "code": code})
    raise SystemExit(1)


def load():
    try:
        from pymicro_wakeword import MicroWakeWord, MicroWakeWordFeatures, Model
    except ImportError:
        fail("missing-wake-model")
    try:
        model = MicroWakeWord.from_builtin(Model.HEY_JARVIS)
        features = MicroWakeWordFeatures()
    except Exception:
        fail("missing-wake-model")
    return model, features


def probabilities(model, features, pcm):
    values = []
    for feature in features.process_streaming(pcm):
        probability = model.process_streaming_prob(feature)
        if probability is None:
            continue
        values.append(float(probability))
    return values


def main():
    model, features = load()
    emit({"op": "ready", "model": "hey_jarvis", "phrase": "Hey Jarvis"})
    for line in sys.stdin:
        if line.strip() == "":
            continue
        try:
            request = json.loads(line)
        except json.JSONDecodeError:
            emit({"op": "error", "code": "bad-request"})
            continue
        op = request.get("op")
        if op == "stop":
            break
        if op == "reset":
            model.reset()
            features.reset()
            emit({"op": "reset"})
            continue
        if op == "score":
            pcm = base64.b64decode(request.get("pcmBase64", ""))
            if len(pcm) % 2 == 1:
                pcm = pcm[:-1]
            # Score this buffer on its own, as an offline clip is scored.
            # A short live frame is not a whole wake phrase.
            model.reset()
            features.reset()
            emit({"op": "probabilities", "values": probabilities(model, features, pcm)})
            continue
        emit({"op": "error", "code": "bad-request"})


if __name__ == "__main__":
    try:
        main()
    except BrokenPipeError:
        raise SystemExit(0)
    except SystemExit:
        raise
    except Exception:
        fail("worker-failed")
