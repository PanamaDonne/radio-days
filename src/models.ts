export const WHISPER_BASE = "Systran/faster-whisper-base.en";
export const WHISPER_TINY = "Systran/faster-whisper-tiny.en";
export const LATENCY_GATE_MS = 3_000;

export type LatencyMeasurement = {
  source: "home-server" | "precheck";
  latencyMs: number;
};

export function whisperModelForMeasurement(measurement: LatencyMeasurement | null): string {
  if (measurement === null || measurement.source === "precheck") {
    return WHISPER_BASE;
  }
  if (measurement.source === "home-server") {
    return measurement.latencyMs > LATENCY_GATE_MS ? WHISPER_TINY : WHISPER_BASE;
  }
  const unreachable: never = measurement.source;
  return unreachable;
}
