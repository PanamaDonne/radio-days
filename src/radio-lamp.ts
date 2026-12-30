export type RadioLampState = "idle" | "listening" | "thinking" | "speaking" | "offline" | "error";

export const LAMP_SAMPLE_MS = 50;
export const LAMP_PWM_HZ = 1_000;

export function lampBrightness(state: RadioLampState, nowMs: number): number {
  switch (state) {
    case "idle":
      return 0.02;
    case "listening":
      return 0.45;
    case "thinking": {
      const period = 2_500;
      const phase = ((nowMs % period) + period) % period;
      const triangle = phase < period / 2 ? phase / (period / 2) : 1 - (phase - period / 2) / (period / 2);
      return 0.2 + triangle * 0.6;
    }
    case "speaking":
      return 1;
    case "offline":
      return Math.floor(nowMs / 250) % 2 === 0 ? 0.7 : 0;
    case "error": {
      const cycle = ((nowMs % 1_000) + 1_000) % 1_000;
      if (cycle < 100 || (cycle >= 200 && cycle < 300)) return 1;
      return 0;
    }
    default: {
      const unreachable: never = state;
      throw new Error(unreachable);
    }
  }
}

export function lampDuty(brightness: number): number {
  const clamped = Math.min(1, Math.max(0, brightness));
  return Math.round(clamped ** 2.2 * 255);
}
