export type UnpromptedKind = "taste-pattern";

export type UnpromptedSpeechPolicy = {
  allow(kind: UnpromptedKind): boolean;
};

// Every unprompted question calls allow before it is spoken. This copy allows it.
// Quiet hours stay out of the product until a later policy replaces allow.
export function openUnpromptedSpeech(): UnpromptedSpeechPolicy {
  return {
    allow() {
      return true;
    },
  };
}
