#!/bin/sh
# Rough latency report in a 4 CPU / 2 GB limit. Local English Whisper and Piper run.
# The chat model is not called. This is not the PAN-300 3 second gate.
set -eu
cd "$(dirname "$0")/.."
ROOT=$PWD

has_word() {
  for word in $1; do
    if [ "$word" = "$2" ]; then
      return 0
    fi
  done
  return 1
}

file_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{ print $1 }'
    return
  fi
  shasum -a 256 "$1" | awk '{ print $1 }'
}

check_sha() {
  actual=$(file_sha256 "$1")
  if [ "$actual" != "$2" ]; then
    echo "The voice file checksum does not match." >&2
    exit 1
  fi
}

prepare() {
  if [ ! -x .venv/bin/python3 ]; then
    python3 -m venv .venv
    .venv/bin/pip install --disable-pip-version-check -r requirements.txt
  fi
  mkdir -p models
  voice=models/en_US-amy-medium.onnx
  voice_json=models/en_US-amy-medium.onnx.json
  if [ -L "$voice" ] || [ -L "$voice_json" ]; then
    echo "The voice file is a link." >&2
    exit 1
  fi
  base=https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/amy/medium
  if [ ! -f "$voice" ]; then
    curl -fL --retry 3 -o "$voice.part" "$base/en_US-amy-medium.onnx"
    mv "$voice.part" "$voice"
  fi
  if [ ! -f "$voice_json" ]; then
    curl -fL --retry 3 -o "$voice_json.part" "$base/en_US-amy-medium.onnx.json"
    mv "$voice_json.part" "$voice_json"
  fi
  check_sha "$voice" cf9ccdec59f05adee47173f6fb4d89e8b0c5f30c178748d2572fe4efd1d2724c
  check_sha "$voice_json" 27490c2197e3e7b566b051fc0b1dae21200e72b44c209731419effdbbe0789e5
  if [ ! -e models/whisper/models--Systran--faster-whisper-base.en/refs/main ]; then
    .venv/bin/python3 -c 'from faster_whisper import WhisperModel; WhisperModel("Systran/faster-whisper-base.en", device="cpu", compute_type="int8", download_root="models/whisper")'
  fi
}

run_node() {
  node --experimental-strip-types src/precheck-cli.ts
}

if [ "${RADIO_DAYS_PRECHECK_CHILD:-}" != "1" ]; then
  prepare
fi
export PATH="$ROOT/.venv/bin:$PATH"

if [ "${RADIO_DAYS_PRECHECK_CHILD:-}" = "1" ]; then
  run_node
  exit $?
fi

if command -v systemd-run >/dev/null 2>&1; then
  if systemd-run --quiet --scope \
    -p MemoryMax=2G \
    -p MemorySwapMax=0 \
    -p CPUQuota=400% \
    env RADIO_DAYS_PRECHECK_CHILD=1 PATH="$PATH" \
    node --experimental-strip-types src/precheck-cli.ts 2>/dev/null
  then
    exit 0
  fi
fi

rel=""
if [ -r /proc/self/cgroup ]; then
  rel=$(awk -F: '/^0::/ { print substr($0, 4) }' /proc/self/cgroup)
fi
here=/sys/fs/cgroup$rel
parent=$(dirname "$here")
child=$parent/radio-days-precheck
# A child limit is used only when cpu and memory are already delegated.
# The parent controller list is never changed.
controls=""
if [ -f "$parent/cgroup.subtree_control" ]; then
  controls=$(cat "$parent/cgroup.subtree_control" 2>/dev/null || true)
fi
if [ "$parent" != "/sys/fs/cgroup" ] && has_word "$controls" cpu && has_word "$controls" memory; then
  rmdir "$child" 2>/dev/null || true
  if mkdir "$child" 2>/dev/null \
    && echo 2147483648 > "$child/memory.max" \
    && echo "400000 100000" > "$child/cpu.max" \
    && echo $$ > "$child/cgroup.procs"
  then
    cleanup() {
      echo $$ > "$here/cgroup.procs" 2>/dev/null || true
      rmdir "$child" 2>/dev/null || true
    }
    trap cleanup EXIT
    set +e
    RADIO_DAYS_PRECHECK_CHILD=1 run_node
    status=$?
    set -e
    cleanup
    trap - EXIT
    exit "$status"
  fi
fi

if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1; then
  exec docker run --rm \
    --cpus=4 \
    --memory=2g \
    --memory-swap=2g \
    -v "$PWD":/work \
    -w /work \
    -e RADIO_DAYS_PRECHECK_CHILD=1 \
    -e PATH="/work/.venv/bin:/usr/local/bin:/usr/bin:/bin" \
    node:24-bookworm-slim \
    node --experimental-strip-types src/precheck-cli.ts
fi

echo "The pre-check is running without the 4 CPU and 2 GB limit." >&2
RADIO_DAYS_PRECHECK_CHILD=1 run_node
