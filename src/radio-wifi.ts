export const RECONNECT_BASE_MS = 1_000;
export const RECONNECT_CAP_MS = 30_000;

export function nextReconnectDelayMs(attempt: number): number {
  const shift = Math.max(0, Math.min(attempt, 16));
  const delay = RECONNECT_BASE_MS * 2 ** shift;
  return Math.min(delay, RECONNECT_CAP_MS);
}
