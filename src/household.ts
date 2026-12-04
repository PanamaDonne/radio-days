import { dataKeyFromEnv } from "./admin/crypto.ts";
import { loadAdminState } from "./admin/store.ts";
import { stationUrlAllowed, type AdminState } from "./admin/state.ts";
import type { Station } from "./station.ts";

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

export function householdExtras(dir: string, env: NodeJS.ProcessEnv): { stations: Station[]; protectedText: string[] } {
  try {
    const state = loadAdminState(dir, dataKeyFromEnv(env));
    return {
      stations: state.stations
        .filter((item) => stationUrlAllowed(item.url))
        .map((item) => ({ name: item.name, url: item.url })),
      protectedText: protectedHouseholdText(state),
    };
  } catch {
    return { stations: [], protectedText: [] };
  }
}
