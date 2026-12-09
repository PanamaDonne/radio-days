import { isLocalModelBaseUrl } from "./local-url.ts";

export type SpeechHop = { kind: "local-worker" } | { kind: "http"; url: string };

export function speechHop(): SpeechHop {
  return { kind: "local-worker" };
}

export function speechLeavesHouse(hop: SpeechHop): boolean {
  switch (hop.kind) {
    case "local-worker":
      return false;
    case "http":
      return !isLocalModelBaseUrl(hop.url);
    default: {
      const unreachable: never = hop;
      return unreachable;
    }
  }
}
