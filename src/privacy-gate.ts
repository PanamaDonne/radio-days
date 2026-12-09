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

export function webSearchQuery(utterance: string): string {
  return utterance.trim();
}

export function searchQueryLeaks(_utterance: string, query: string, protectedText: readonly string[]): boolean {
  const haystack = query.toLowerCase();
  return protectedText.some((text) => {
    const needle = text.trim().toLowerCase();
    return needle.length > 0 && haystack.includes(needle);
  });
}
