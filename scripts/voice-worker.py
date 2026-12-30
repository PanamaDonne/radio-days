#!/usr/bin/env python3
"""Local Whisper and Piper. Kokoro is selected in the house server. Audio stays in memory."""

import base64
import json
import os
import sys
from pathlib import Path

WHISPER_MODEL = "Systran/faster-whisper-small"
DEFAULT_VOICE = "en_US-lessac-medium"
SWEDISH_VOICE = "sv_SE-nst-medium"
DEFAULT_LANGUAGE = "en"
SWEDISH_LANGUAGE = "sv"
SWEDISH_MIN_PROBABILITY = 0.5
ROOT = Path(__file__).resolve().parent.parent
MODEL_DIR = ROOT / "models"


def emit(payload):
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def fail(code):
    emit({"op": "error", "code": code})
    raise SystemExit(1)


def speech_engine():
    engine = os.environ.get("RADIO_DAYS_TTS", "piper").strip().lower()
    if engine not in ("piper", "kokoro"):
        fail("speech-remote")
    return engine


def piper_voice_file(voice_id):
    if voice_id not in (DEFAULT_VOICE, SWEDISH_VOICE):
        fail("missing-piper-voice")
    path = (MODEL_DIR / f"{voice_id}.onnx").resolve()
    if path.parent != MODEL_DIR.resolve() or not path.is_file():
        fail("missing-piper-voice")
    return path


def choose_listen_language(detected, probability):
    if detected == SWEDISH_LANGUAGE and isinstance(probability, (int, float)) and probability >= SWEDISH_MIN_PROBABILITY:
        return SWEDISH_LANGUAGE
    return DEFAULT_LANGUAGE


def load_models(engine):
    try:
        import numpy as np
        from faster_whisper import WhisperModel
    except ImportError:
        fail("missing-python-packages")
    voices = None
    if engine == "piper":
        try:
            from piper import PiperVoice
        except ImportError:
            fail("missing-python-packages")
        requested = os.environ.get("RADIO_DAYS_TTS_VOICE", "").strip() or DEFAULT_VOICE
        if requested not in (DEFAULT_VOICE, SWEDISH_VOICE):
            fail("missing-piper-voice")
        voices = {
            DEFAULT_LANGUAGE: PiperVoice.load(str(piper_voice_file(DEFAULT_VOICE))),
            SWEDISH_LANGUAGE: PiperVoice.load(str(piper_voice_file(SWEDISH_VOICE))),
        }
    elif engine != "kokoro":
        fail("speech-remote")
    offline = os.environ.get("HF_HUB_OFFLINE") == "1"
    whisper = WhisperModel(
        WHISPER_MODEL,
        device="cpu",
        compute_type="int8",
        download_root=str(MODEL_DIR / "whisper"),
        local_files_only=offline,
    )
    return np, whisper, voices


def transcribe(np, whisper, pcm):
    audio = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
    language = DEFAULT_LANGUAGE
    try:
        detected, probability, _all = whisper.detect_language(audio)
        language = choose_listen_language(detected, probability)
    except Exception:
        language = DEFAULT_LANGUAGE
    # The whole clip is transcribed. A voice-activity filter drops the gaps inside a request.
    segments, _info = whisper.transcribe(audio, vad_filter=False, language=language)
    return "".join(segment.text for segment in segments).strip(), language


def speak(voice, text):
    chunks = list(voice.synthesize(text))
    if not chunks:
        return "", 22050
    pcm = b"".join(chunk.audio_int16_bytes for chunk in chunks)
    return base64.b64encode(pcm).decode("ascii"), chunks[0].sample_rate


def main():
    engine = speech_engine()
    np, whisper, voices = load_models(engine)
    voice_name = DEFAULT_VOICE if engine == "piper" else os.environ.get("RADIO_DAYS_TTS_VOICE", "").strip()
    emit({"op": "ready", "whisper": WHISPER_MODEL, "voice": voice_name, "engine": engine})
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
        if op == "transcribe":
            pcm = base64.b64decode(request.get("pcmBase64", ""))
            text, language = transcribe(np, whisper, pcm)
            emit({"op": "transcript", "text": text, "language": language})
            continue
        if op == "speak":
            if voices is None:
                emit({"op": "error", "code": "speech-remote"})
                continue
            language = request.get("language")
            voice = voices[SWEDISH_LANGUAGE] if language == SWEDISH_LANGUAGE else voices[DEFAULT_LANGUAGE]
            encoded, rate = speak(voice, str(request.get("text", "")))
            emit({"op": "audio", "pcmBase64": encoded, "sampleRateHz": rate})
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
