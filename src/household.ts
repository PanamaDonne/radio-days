import { dataKeyFromEnv } from "./admin/crypto.ts";
import { loadAdminState } from "./admin/store.ts";
import type { AdminState } from "./admin/state.ts";

export function protectedHouseholdText(state: AdminState): string[] {
  const texts = [
    state.calendarToken,
    state.wifiPassword,
    ...state.memories.map((item) => item.text),
    ...state.habits.map((item) => item.text),
    ...state.watches.map((item) => item.text),
    ...state.reminders.map((item) => item.text),
  ];
  return texts.map((text) => text.trim()).filter((text) => text.length > 0);
}

export function householdExtras(dir: string, env: NodeJS.ProcessEnv): { protectedText: string[] } {
  try {
    const state = loadAdminState(dir, dataKeyFromEnv(env));
    return { protectedText: protectedHouseholdText(state) };
  } catch {
    return { protectedText: [] };
  }
}
