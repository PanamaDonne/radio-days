export type LampState = "idle" | "listening" | "thinking" | "waiting";

export type ButtonEffect = "push-to-talk" | "barge-in" | "approval-unused";

export class Lamp {
  state: LampState = "idle";
  readonly history: LampState[] = ["idle"];

  set(state: LampState): void {
    this.state = state;
    this.history.push(state);
  }
}

export function benchPress(chunk: Buffer): "press" | "stop" | "ignore" {
  if (chunk.length === 0) return "ignore";
  if (chunk.includes(0x03) || chunk.includes(0x04)) return "stop";
  return "press";
}

export function pressButton(state: LampState): { effect: ButtonEffect; ranOutsideAction: boolean } {
  switch (state) {
    case "idle":
    case "listening":
      return { effect: "push-to-talk", ranOutsideAction: false };
    case "thinking":
      return { effect: "barge-in", ranOutsideAction: false };
    case "waiting":
      return { effect: "approval-unused", ranOutsideAction: false };
    default: {
      const unreachable: never = state;
      throw new Error(unreachable);
    }
  }
}
