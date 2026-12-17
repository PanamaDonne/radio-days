import { spotifySetVolume, type SpotifySpawn } from "./spotify-app.ts";

export const HOUSE_VOLUME_MAX = 100;
export const HOUSE_VOLUME_STEP = 20;

let level = HOUSE_VOLUME_MAX;

export function currentHouseLevel(): number {
  return level;
}

export function resetHouseLevel(): void {
  level = HOUSE_VOLUME_MAX;
}

export function stepHouseLevel(direction: "up" | "down"): number {
  const next = direction === "up" ? level + HOUSE_VOLUME_STEP : level - HOUSE_VOLUME_STEP;
  level = Math.min(HOUSE_VOLUME_MAX, Math.max(0, next));
  return level;
}

export async function spokenVolume(
  direction: "up" | "down",
  env: NodeJS.ProcessEnv,
  spawnImpl?: SpotifySpawn,
): Promise<number> {
  const next = stepHouseLevel(direction);
  await spotifySetVolume(env, next, spawnImpl);
  return next;
}

export function scalePcm(pcm: Buffer, volume: number): Buffer {
  if (volume >= HOUSE_VOLUME_MAX) return pcm;
  const gain = volume <= 0 ? 0 : volume / HOUSE_VOLUME_MAX;
  const scaled = Buffer.alloc(pcm.length);
  for (let index = 0; index + 1 < pcm.length; index += 2) {
    const sample = Math.round(pcm.readInt16LE(index) * gain);
    const clamped = sample < -32_768 ? -32_768 : sample > 32_767 ? 32_767 : sample;
    scaled.writeInt16LE(clamped, index);
  }
  return scaled;
}
