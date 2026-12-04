export function configuredEnv(env: NodeJS.ProcessEnv, name: string): string | undefined {
  const value = env[name];
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  return trimmed;
}

export function adminBindHost(env: NodeJS.ProcessEnv): string {
  return configuredEnv(env, "RADIO_DAYS_ADMIN_HOST") ?? "127.0.0.1";
}
