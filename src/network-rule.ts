// Music may leave the house only on these paths: web search, web radio, the
// local Spotify app, and the MusicBrainz catalog. Anything else is refused.
export const MUSIC_NETWORK = ["web-search", "web-radio", "spotify", "musicbrainz"] as const;

export type MusicNetwork = (typeof MUSIC_NETWORK)[number];

export function musicNetworkAllows(path: string): path is MusicNetwork {
  return (MUSIC_NETWORK as readonly string[]).includes(path);
}
