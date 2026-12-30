#!/bin/sh
# Rough latency report in a 4 CPU / 2 GB limit. Local Whisper and Piper run.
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

prepare() {
  if [ ! -x .venv/bin/python3 ]; then
    python3 -m venv .venv
    .venv/bin/pip install --disable-pip-version-check -r requirements.txt
  fi
  mkdir -p models
  fetch_voice() {
    voice=$1
    voice_json=$2
    base=$3
    file=$4
    if [ -L "$voice" ] || [ -L "$voice_json" ]; then
      echo "The voice file is a link." >&2
      exit 1
    fi
    if [ ! -f "$voice" ]; then
      curl -fL --retry 3 -o "$voice.part" "$base/$file.onnx"
      mv "$voice.part" "$voice"
    fi
    if [ ! -f "$voice_json" ]; then
      curl -fL --retry 3 -o "$voice_json.part" "$base/$file.onnx.json"
      mv "$voice_json.part" "$voice_json"
    fi
  }
  fetch_voice models/en_US-lessac-medium.onnx models/en_US-lessac-medium.onnx.json \
    https://huggingface.co/rhasspy/piper-voices/resolve/main/en/en_US/lessac/medium en_US-lessac-medium
  fetch_voice models/sv_SE-nst-medium.onnx models/sv_SE-nst-medium.onnx.json \
    https://huggingface.co/rhasspy/piper-voices/resolve/main/sv/sv_SE/nst/medium sv_SE-nst-medium
  if [ ! -e models/whisper/models--Systran--faster-whisper-small/refs/main ]; then
    .venv/bin/python3 -c 'from faster_whisper import WhisperModel; WhisperModel("Systran/faster-whisper-small", device="cpu", compute_type="int8", download_root="models/whisper")'
  fi
  node --experimental-strip-types src/model-checksum-cli.ts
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

rel=$(awk -F: '/^0::/ { print substr($0, 4) }' /proc/self/cgroup)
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
  # The host venv points at the host Python. A Node-only image does not have that interpreter.
  context=$(mktemp -d)
  cp requirements.txt "$context/requirements.txt"
  cat > "$context/Dockerfile" <<'EOF'
FROM node:24-trixie-slim
RUN apt-get update \
  && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends python3 python3-venv python3-pip ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY requirements.txt /tmp/requirements.txt
RUN python3 -m venv /opt/venv \
  && /opt/venv/bin/pip install --disable-pip-version-check -r /tmp/requirements.txt
EOF
  docker build -t radio-days-precheck "$context"
  rm -rf "$context"
  exec docker run --rm \
    --cpus=4 \
    --memory=2g \
    --memory-swap=2g \
    -v "$PWD":/work \
    -w /work \
    -e RADIO_DAYS_PRECHECK_CHILD=1 \
    -e PATH="/opt/venv/bin:/usr/local/bin:/usr/bin:/bin" \
    -e HF_HUB_OFFLINE=1 \
    radio-days-precheck \
    node --experimental-strip-types src/precheck-cli.ts
fi

echo "The pre-check is running without the 4 CPU and 2 GB limit." >&2
RADIO_DAYS_PRECHECK_CHILD=1 run_node
