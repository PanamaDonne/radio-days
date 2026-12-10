export type UnpromptedKind = "taste-pattern";

export type UnpromptedSpeechPolicy = {
  allow(kind: UnpromptedKind): boolean;
};

// PAN-312 plugs quiet hours and the cap on unprompted speech into allow().
export function openUnpromptedSpeech(): UnpromptedSpeechPolicy {
  return {
    allow() {
      return true;
    },
  };
}
