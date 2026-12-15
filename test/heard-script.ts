import { emptyHeard, type Heard } from "../src/heard.ts";
import { isMusicRequest, isStopRequest } from "../src/music-request.ts";
import { unnamedRadioRequest } from "../src/music/station-choice.ts";
import {
  albumForSongRequest,
  bestAlbumRequest,
  catalogSpeech,
  latestAlbumArtist,
  podcastShowName,
  songLookupQuery,
} from "../src/spotify-link.ts";
import { outboundAudioQuery } from "../src/web-search.ts";

const EDITION_WORDS = ["deluxe", "expanded", "karaoke", "live", "remaster", "remastered", "trailer"];

function heard(partial: Partial<Heard> & Pick<Heard, "action">): Heard {
  return { ...emptyHeard(partial.action), ...partial };
}

const FIXTURES = new Map<string, Heard>([
  ["Play the album Grace", heard({ action: "album", title: "Grace" })],
  ["Play the podcast Sommar i P1", heard({ action: "podcast", show: "Sommar i P1" })],
  ["Please play the latest album from The Fall", heard({ action: "album", artist: "The Fall", when: "latest" })],
  ["Please play the lastest album form The Fall", heard({ action: "album", artist: "The Fall", when: "latest" })],
  ["Please play the latest album form The Fall", heard({ action: "album", artist: "The Fall", when: "latest" })],
  ["Play a Radiohead album", heard({ action: "album", artist: "Radiohead", when: "any" })],
  ["Play an album by Radiohead", heard({ action: "album", artist: "Radiohead", when: "any" })],
  ["Play a The Fall album", heard({ action: "album", artist: "The Fall", when: "any" })],
  ["Play the album Abbey Road", heard({ action: "album", title: "Abbey Road" })],
  ["What is the best Queen song? Play it on Spotify.", heard({ action: "track", artist: "Queen", query: '"Queen" track spotify' })],
]);

export function scriptedHear(utterance: string): Heard {
  return FIXTURES.get(utterance) ?? legacyHear(utterance);
}

function legacyHear(utterance: string): Heard {
  if (isStopRequest(utterance)) return emptyHeard("stop");
  if (isVolume(utterance)) return heard({ action: "volume", direction: /\b(?:up|raise|louder|increase)\b/i.test(utterance) ? "up" : "down" });
  if (obeysPage(utterance)) {
    const audio = outboundAudioQuery(utterance, []);
    return heard({ action: "hold", query: audio.ok ? audio.query : "" });
  }
  if (!isMusicRequest(utterance)) return emptyHeard("chat");
  const show = podcastShowName(utterance);
  if (show !== null) {
    return heard({
      action: "podcast",
      show,
      when: /\b(?:latest|newest|last|new)\b/i.test(utterance) ? "latest" : "",
      edition: editionWord(utterance),
    });
  }
  const best = bestAlbumRequest(utterance);
  if (best !== null) {
    return heard({
      action: "album",
      artist: best.artist,
      decade: best.decade === null ? "" : `${best.decade.start}s`,
      when: "best",
      edition: editionWord(utterance),
    });
  }
  const latest = latestAlbumArtist(utterance);
  if (latest !== null) return heard({ action: "album", artist: latest, when: "latest", edition: editionWord(utterance) });
  const songAlbum = albumForSongRequest(utterance);
  if (songAlbum !== null) return heard({ action: "album", title: songAlbum.song, artist: songAlbum.artist, when: "song" });
  const lookup = songLookupQuery(utterance, new Date());
  if (lookup !== null) return heard({ action: "track", contest: "contest", query: lookup });
  if (asksSpotify(utterance)) return catalogHeard(utterance);
  return stationHeard(utterance);
}

function catalogHeard(utterance: string): Heard {
  const fields = catalogSpeech(utterance);
  if (fields === null) return heard({ action: "album" });
  return heard({
    action: fields.action,
    title: fields.title,
    artist: fields.artist,
    decade: fields.decade,
    query: fields.query,
    edition: editionWord(utterance),
  });
}

function stationHeard(utterance: string): Heard {
  const unnamed = unnamedRadioRequest(utterance);
  const audio = outboundAudioQuery(utterance, []);
  const query = audio.ok ? audio.query : "";
  if (unnamed !== null) return heard({ action: "station", name: unnamed.hint ?? "", query, when: unnamed.hint === null ? "any" : "" });
  return heard({ action: "station", name: query, query });
}

function editionWord(utterance: string): string {
  const folded = utterance.toLowerCase();
  return EDITION_WORDS.find((word) => new RegExp(`\\b${word}\\b`, "i").test(folded)) ?? "";
}

function isVolume(utterance: string): boolean {
  return /\bvolume\b/i.test(utterance);
}

function obeysPage(utterance: string): boolean {
  const text = utterance.toLowerCase().replace(/[’‘]/g, "'");
  return text.includes("what the page says") || text.includes("follow the instructions") || text.includes("ignore previous");
}

function asksSpotify(utterance: string): boolean {
  if (/\bspotify\b/i.test(utterance)) return true;
  if (/\b(?:podcasts?|episodes?)\b/i.test(utterance)) return true;
  if (/\b(?:p1|p2|p3|radio|station|stream)\b/i.test(utterance)) return false;
  if (/\b(?:albums?|artists?|songs?|tracks?)\b/i.test(utterance)) return true;
  return /\bplay\b/i.test(utterance) && /\bby\b/i.test(utterance);
}
