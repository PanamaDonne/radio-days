// Music may leave the house only on these paths. The local Spotify app is the
// third path: web search, web radio, and Spotify. Anything else is refused.
export const MUSIC_NETWORK = ["web-search", "web-radio", "spotify"] as const;

export type MusicNetwork = (typeof MUSIC_NETWORK)[number];

export function musicNetworkAllows(path: string): path is MusicNetwork {
  return (MUSIC_NETWORK as readonly string[]).includes(path);
}
