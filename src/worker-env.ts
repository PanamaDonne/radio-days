const HIDDEN_FROM_LOCAL_MODELS = [
  "RADIO_DAYS_API_KEY",
  "RADIO_DAYS_PAIRING_KEY",
  "RADIO_DAYS_PROVIDER_BASE_URL",
  "RADIO_DAYS_ADMIN_DATA_KEY",
  "RADIO_DAYS_ADMIN_ALLOWLIST",
  "RADIO_DAYS_DATABASE_URL",
  "RADIO_DAYS_TTS_API_KEY",
  "RADIO_DAYS_TTS_BASE_URL",
  "RADIO_DAYS_CALENDAR_TOKEN",
  "RADIO_DAYS_CALENDAR_URL",
  "RADIO_DAYS_SEARCH_TOKEN",
  "RADIO_DAYS_MAIL_TOKEN",
  "RADIO_DAYS_MAIL_URL",
  "RADIO_DAYS_WEBHOOK_URL",
  "RADIO_DAYS_WEBHOOK_SECRET",
  "RADIO_DAYS_CALLBACK_URL",
  "RADIO_DAYS_CALLBACK_SECRET",
] as const;

const SPEECH_WORKER_KEYS = ["RADIO_DAYS_TTS", "RADIO_DAYS_TTS_VOICE"] as const;

export function secretValues(env: NodeJS.ProcessEnv): string[] {
  const values: string[] = [];
  for (const name of HIDDEN_FROM_LOCAL_MODELS) {
    const value = env[name];
    if (typeof value === "string" && value.length > 0) values.push(value);
  }
  return values;
}

export function envForLocalModels(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy: NodeJS.ProcessEnv = { ...env };
  for (const name of HIDDEN_FROM_LOCAL_MODELS) {
    delete copy[name];
  }
  return copy;
}

export function envForCapture(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const copy = envForLocalModels(env);
  delete copy.SOX_OPTS;
  return copy;
}

export function envForSpeechWorker(env: NodeJS.ProcessEnv, overlay: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  const copy = envForLocalModels(env);
  for (const key of SPEECH_WORKER_KEYS) {
    const value = overlay[key];
    if (typeof value === "string" && value.length > 0) copy[key] = value;
  }
  return copy;
}
