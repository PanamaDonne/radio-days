import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../src/config.ts";
import { lookupDiscography, matchCatalogTitle, pickStudioAlbum, readAlbumForSong, readCatalogAlbums, readCatalogArtist, type CatalogAlbum } from "../src/discography.ts";
import type { StationLookup } from "../src/station.ts";
import { replyTo } from "../src/reply.ts";

const config = resolveConfig("default");
const searchEnv = {
  RADIO_DAYS_PROVIDER_BASE_URL: "http://127.0.0.1:11434/v1",
  RADIO_DAYS_MODEL: "local-model",
  RADIO_DAYS_API_KEY: "fake-key",
  RADIO_DAYS_SEARCH_URL: "http://127.0.0.1:8080",
  RADIO_DAYS_SEARCH_TOKEN: "search-token",
};
const KATE = "4b585938-f271-45e2-b19a-91c634b5e396";
const KICK = `https://open.spotify.com/album/${"a".repeat(22)}`;
const HOUNDS = `https://open.spotify.com/album/${"b".repeat(22)}`;
const AERIAL = `https://open.spotify.com/album/${"c".repeat(22)}`;
const publicHost = async () => ["203.0.113.10"];

const GROUPS = {
  "release-group-count": 5,
  "release-groups": [
    release("The Whole Story", "1975-11-10", ["Compilation"]),
    release("Live at Hammersmith Odeon", "1979-01-01", ["Live"]),
    release("Hounds of Love", "1985-07-30", []),
    release("The Kick Inside", "1978-01-12", []),
    release("Aerial", "2005-10-03", []),
    release("Before the Dawn", "2016-11-25", ["Live"]),
  ],
};

function release(title: string, date: string, secondary: string[]) {
  return { title, "primary-type": "Album", "secondary-types": secondary, "first-release-date": date };
}

function ready() {
  return {
    async running() {
      return true;
    },
    async play(target: { title: string; artist: string }) {
      return { text: "", subject: target };
    },
    async reachesRadio() {
      return true;
    },
  };
}

function heardJson(fields: Record<string, string>): string {
  return JSON.stringify({
    action: "refuse",
    title: "",
    artist: "",
    show: "",
    name: "",
    query: "",
    when: "",
    decade: "",
    year: "",
    direction: "",
    contest: "",
    edition: "",
    ...fields,
  });
}

function model(when: "first" | "latest") {
  return Response.json({
    choices: [{ message: { content: heardJson({ action: "album", artist: "Kate Bush", when }) } }],
    usage: { total_tokens: 4 },
  });
}

test("a compilation and a live album do not become the first or latest studio album", () => {
  const read = readCatalogAlbums(GROUPS, []);
  const studio = (read?.albums ?? []).filter((album) => album.studio);
  assert.deepEqual(
    studio.map((album) => album.title),
    ["Hounds of Love", "The Kick Inside", "Aerial"],
  );
  assert.equal(pickStudioAlbum(studio, "first")?.title, "The Kick Inside");
  assert.equal(pickStudioAlbum(studio, "latest")?.title, "Aerial");
});

async function studioAlbum(
  artist: string,
  which: "first" | "latest",
  fetchImpl: (url: string, init?: RequestInit) => Promise<Response>,
  lookupHost: StationLookup,
  secrets: readonly string[],
): Promise<{ title: string; artist: string } | null> {
  const discography = await lookupDiscography(artist, fetchImpl, lookupHost, secrets);
  if (discography === null || discography === "unavailable") return null;
  const picked = pickStudioAlbum(
    discography.albums.filter((album) => album.studio),
    which,
  );
  if (picked === null) return null;
  return { title: picked.title, artist: discography.artist };
}

test("the debut on a later catalog page is the first album", async () => {
  const first = await studioAlbum("Kate Bush", "first", async (url) => page(url), publicHost, []);
  assert.equal(first?.title, "The Kick Inside");
});

test("a catalog lookup stays on the MusicBrainz JSON API and ignores a private address", async () => {
  let calls = 0;
  const named = await studioAlbum(
    "Kate Bush",
    "first",
    async () => {
      calls += 1;
      throw new Error("opened");
    },
    async () => ["127.0.0.1"],
    [],
  );
  assert.equal(named, null);
  assert.equal(calls, 0);

  const low = await studioAlbum(
    "Kate Bush",
    "first",
    async (url) => {
      calls += 1;
      const parsed = new URL(url);
      assert.equal(parsed.hostname, "musicbrainz.org");
      assert.equal(parsed.protocol, "https:");
      assert.equal(parsed.pathname, "/ws/2/artist");
      return Response.json({ artists: [{ id: KATE, name: "Kate Bush Tribute", score: 100 }, { id: KATE, name: "Kate Bush", score: 80 }] });
    },
    publicHost,
    [],
  );
  assert.equal(low, null);
  assert.equal(calls, 1);
});

test("the first album is the catalog debut, not the later album in the Spotify hits", async () => {
  const queries: string[] = [];
  const heard = await replyTo("Play the first album by Kate Bush", config, 0, searchEnv, async (url, init) => {
    if (url.includes("/chat/completions")) return model("first");
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return catalog(parsed, init);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    queries.push(query);
    if (query === '"Kate Bush" album spotify') {
      return Response.json({
        results: [
          { title: "The Kick Inside - Album by Kate Bush", content: "Released in 1978.", url: KICK },
          { title: "Hounds of Love - Album by Kate Bush", content: "Released in 1985.", url: HOUNDS },
        ],
      });
    }
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.deepEqual(queries, ['"Kate Bush" album spotify']);
  assert.equal(heard.startedUrl, KICK);
  assert.equal(heard.text, "Playing The Kick Inside by Kate Bush.");
  assert.equal(heard.startedUrl === HOUNDS, false);
});

test("an album by an artist is a studio album, not the compilation Spotify lists first", async () => {
  const compilation = `https://open.spotify.com/album/${"d".repeat(22)}`;
  const hounds = HOUNDS;
  const queries: string[] = [];
  const heard = await replyTo("Play an album by Kate Bush", config, 0, searchEnv, async (url, init) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Kate Bush", when: "any" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return catalog(parsed, init);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    queries.push(query);
    return Response.json({
      results: [
        { title: "The Whole Story - Album by Kate Bush", content: "Released in 1986.", url: compilation },
        { title: "Hounds of Love - Album by Kate Bush", content: "Released in 1985.", url: hounds },
      ],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.deepEqual(queries, ['"Kate Bush" album spotify']);
  assert.equal(heard.startedUrl, hounds);
  assert.equal(heard.text, "Playing Hounds of Love by Kate Bush.");
  assert.equal(heard.startedUrl === compilation, false);
});

test("a decade album is a studio album from that decade", async () => {
  const early = `https://open.spotify.com/album/${"e".repeat(22)}`;
  const saving = `https://open.spotify.com/album/${"f".repeat(22)}`;
  const queries: string[] = [];
  const heard = await replyTo("Play a 80s album by the Fall", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", title: "This Is the Fall", artist: "The Fall", decade: "1980s" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return fallCatalog(parsed);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    queries.push(query);
    if (query === '"This Nation\'s Saving Grace" "The Fall" album spotify') {
      return Response.json({
        results: [{ title: "This Nation's Saving Grace - Album by The Fall", content: "Released in 1985.", url: saving }],
      });
    }
    return Response.json({
      results: [{ title: "Live at the Witch Trials - Album by The Fall", content: "Released in 1979.", url: early }],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(queries.includes('"This Is the Fall" "The Fall" album spotify'), false);
  assert.equal(heard.startedUrl, saving);
  assert.equal(heard.text, "Playing This Nation's Saving Grace by The Fall.");
  assert.equal(heard.startedUrl === early, false);
});

test("the album that contains a song is the catalog album, not a different album named in a snippet", async () => {
  const parachutes = `https://open.spotify.com/album/${"1".repeat(22)}`;
  const wrong = `https://open.spotify.com/album/${"2".repeat(22)}`;
  const heard = await replyTo("Play the album with the song Yellow", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", title: "Yellow", artist: "Coldplay", when: "song" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") {
      assert.equal(parsed.pathname, "/ws/2/recording");
      return Response.json({
        recordings: [
          {
            title: "Yellow",
            score: 100,
            "artist-credit": [{ name: "Someone Else" }],
            releases: [{ title: "Cover Album", "release-group": { title: "Cover Album", "primary-type": "Album", "secondary-types": [] } }],
          },
          {
            title: "Yellow",
            score: 100,
            "artist-credit": [{ name: "Coldplay" }],
            releases: [{ title: "Parachutes", "release-group": { title: "Parachutes", "primary-type": "Album", "secondary-types": [] } }],
          },
        ],
      });
    }
    const query = parsed.searchParams.get("q") ?? "";
    if (query === '"Parachutes" "Coldplay" album spotify') {
      return Response.json({
        results: [{ title: "Parachutes - Album by Coldplay", content: "Released in 2000.", url: parachutes }],
      });
    }
    return Response.json({
      results: [{ title: "Yellow - song by Coldplay", content: "From the album A Rush of Blood to the Head by Coldplay.", url: wrong }],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(heard.startedUrl, parachutes);
  assert.equal(heard.text, "Playing Parachutes by Coldplay.");
  assert.equal(heard.startedUrl === wrong, false);
});

test("a named album uses the catalog title when a compilation would otherwise play", async () => {
  const compilation = `https://open.spotify.com/album/${"3".repeat(22)}`;
  const heard = await replyTo("Play Hounds of Love by Kate Bush", config, 0, searchEnv, async (url, init) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", title: "Hounds of Love", artist: "Kate Bush" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return catalog(parsed, init);
    const query = parsed.searchParams.get("q") ?? "";
    if (query === '"Hounds of Love" "Kate Bush" album spotify') {
      return Response.json({
        results: [{ title: "Hounds of Love - Album by Kate Bush", content: "Released in 1985.", url: HOUNDS }],
      });
    }
    return Response.json({
      results: [{ title: "The Whole Story - Album by Kate Bush", content: "Released in 1986.", url: compilation }],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(heard.startedUrl, HOUNDS);
  assert.equal(heard.text, "Playing Hounds of Love by Kate Bush.");
  assert.equal(heard.startedUrl === compilation, false);
});

test("the latest album in a decade is the newest studio album inside that decade", () => {
  const albums: CatalogAlbum[] = [
    { title: "Illmatic", released: "1994-04-19", studio: true },
    { title: "I Am...", released: "1999-04-06", studio: true },
    { title: "Street's Disciple", released: "2004-11-30", studio: true },
    { title: "Illmatic Live", released: "1994-01-01", studio: false },
  ];
  const nineties = albums.filter((album) => album.studio && album.released.startsWith("199"));
  assert.equal(pickStudioAlbum(nineties, "latest")?.title, "I Am...");
  assert.equal(matchCatalogTitle(albums, "Illmatic")?.title, "Illmatic");
  assert.equal(readAlbumForSong({
    recordings: [
      {
        title: "Yellow",
        score: 100,
        "artist-credit": [{ name: "Coldplay" }],
        releases: [{ "release-group": { title: "Parachutes", "primary-type": "Album", "secondary-types": ["Live"] } }],
      },
    ],
  }, "Yellow", "Coldplay", [])?.title, "Parachutes");
});

test("the latest album is the newest catalog studio album, not a later live album", async () => {
  const queries: string[] = [];
  const heard = await replyTo("Play the latest album by Kate Bush", config, 0, searchEnv, async (url, init) => {
    if (url.includes("/chat/completions")) return model("latest");
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return catalog(parsed, init);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    queries.push(query);
    if (query === '"Kate Bush" album spotify') {
      return Response.json({
        results: [
          { title: "Aerial - Album by Kate Bush", content: "Released in 2005.", url: AERIAL },
          { title: "Hounds of Love - Album by Kate Bush", content: "Released in 1985.", url: HOUNDS },
        ],
      });
    }
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.deepEqual(queries, ['"Kate Bush" album spotify']);
  assert.equal(heard.startedUrl, AERIAL);
  assert.equal(heard.text, "Playing Aerial by Kate Bush.");
  assert.equal(heard.startedUrl === HOUNDS, false);
});

test("the first album retries a busy catalog instead of a later Spotify hit", async () => {
  const bleach = `https://open.spotify.com/album/${"n".repeat(22)}`;
  const wishkah = `https://open.spotify.com/album/${"w".repeat(22)}`;
  const debut = `https://open.spotify.com/album/${"y".repeat(22)}`;
  const later = `https://open.spotify.com/album/${"z".repeat(22)}`;
  const nirvana = await replyTo("Play the first Nirvana album", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Nirvana", when: "first" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return busyCatalog(parsed, "Nirvana", NIRVANA, [
      release("From the Muddy Banks of the Wishkah", "1996-10-01", ["Live"]),
      release("Nevermind", "1991-09-24", []),
      release("Bleach", "1989-06-15", []),
    ]);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    if (query === '"Bleach" "Nirvana" album spotify') {
      return Response.json({ results: [{ title: "Bleach - Album by Nirvana", content: "Released in 1989.", url: bleach }] });
    }
    return Response.json({
      results: [{ title: "From The Muddy Banks Of The Wishkah - Album by Nirvana", content: "Released in 1996.", url: wishkah }],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(nirvana.startedUrl, bleach);
  assert.equal(nirvana.text, "Playing Bleach by Nirvana.");
  assert.equal(nirvana.startedUrl === wishkah, false);

  const dylan = await replyTo("Play the first Bob Dylan album", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Bob Dylan", when: "first" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return busyCatalog(parsed, "Bob Dylan", DYLAN, [
      release("Another Side of Bob Dylan", "1964-08-08", []),
      release("The Freewheelin' Bob Dylan", "1963-05-27", []),
      release("Bob Dylan", "1962-03-19", []),
    ]);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    if (query === '"Bob Dylan" "Bob Dylan" album spotify') {
      return Response.json({ results: [{ title: "Bob Dylan - Album by Bob Dylan", content: "Released in 1962.", url: debut }] });
    }
    return Response.json({
      results: [{ title: "Another Side Of Bob Dylan - Album by Bob Dylan", content: "Released in 1964.", url: later }],
    });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(dylan.startedUrl, debut);
  assert.equal(dylan.text, "Playing Bob Dylan by Bob Dylan.");
  assert.equal(dylan.startedUrl === later, false);
});

test("a first album does not play a later Spotify hit when the catalog stays busy", async () => {
  const wishkah = `https://open.spotify.com/album/${"w".repeat(22)}`;
  const queries: string[] = [];
  const heard = await replyTo("Play the first Nirvana album", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Nirvana", when: "first" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return new Response(null, { status: 503 });
    if (!url.includes("/search")) throw new Error("opened");
    queries.push(parsed.searchParams.get("q") ?? "");
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(queries.length, 1);
  assert.equal(queries[0], '"Nirvana" album spotify');
  assert.equal(heard.startedUrl, undefined);
  assert.equal(heard.text, "I found nothing on the web.");
  assert.equal(heard.startedUrl === wishkah, false);
});

test("a first album does not play a later Spotify hit when the catalog returns 500", async () => {
  await catalogFailureDoesNotPlay("first", 500);
});

test("a latest album does not play a Spotify hit when the catalog times out", async () => {
  await catalogFailureDoesNotPlay("latest", "timeout");
});

test("a first album does not play a later Spotify hit when the catalog returns 403", async () => {
  await catalogFailureDoesNotPlay("first", 403);
});

test("a latest album does not play a Spotify hit when the catalog returns 404", async () => {
  await catalogFailureDoesNotPlay("latest", 404);
});

test("catalog artist names match dotted speech spellings but not near-collisions", () => {
  const id = "44444444-4444-4444-8444-444444444444";
  const artists = (name: string) => ({ artists: [{ id, name, score: 100 }] });
  for (const [catalog, asked] of [
    ["Dr. Dre", "Dr Dre"],
    ["Mr. Big", "Mr Big"],
    ["St. Vincent", "St Vincent"],
    ["B.B. King", "BB King"],
    ["1. FC Köln", "1 FC Köln"],
    ["Tool.", "Tool"],
    ["!!!", "!!!"],
    ["R.E.M.", "REM"],
    ["AC/DC", "AC-DC"],
  ] as const) {
    assert.deepEqual(readCatalogArtist(artists(catalog), asked), { id, name: catalog }, `${catalog} / ${asked}`);
  }
  assert.equal(readCatalogArtist(artists("U2"), "U.2"), null);
  assert.equal(readCatalogArtist(artists("ab"), "a.b"), null);
  assert.equal(readCatalogArtist(artists("R.E.M. Tribute"), "REM"), null);
  assert.equal(readCatalogArtist(artists("---"), "..."), null);
  assert.equal(readCatalogArtist(artists("REM"), "R.E.M. Tribute"), null);
  assert.equal(readCatalogArtist(artists("Hotchip"), "Hot Chip"), null);
});

async function catalogFailureDoesNotPlay(when: "first" | "latest", failure: 500 | 403 | 404 | "timeout"): Promise<void> {
  const wishkah = `https://open.spotify.com/album/${"w".repeat(22)}`;
  const queries: string[] = [];
  const heard = await replyTo(`Play the ${when} Nirvana album`, config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Nirvana", when }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") {
      if (failure === "timeout") throw new Error("timed out");
      return new Response(null, { status: failure });
    }
    if (!url.includes("/search")) throw new Error("opened");
    queries.push(parsed.searchParams.get("q") ?? "");
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(queries.length, 1);
  assert.equal(queries[0], `"Nirvana" album spotify`);
  assert.equal(heard.startedUrl, undefined);
  assert.equal(heard.text, "I found nothing on the web.");
  assert.equal(heard.startedUrl === wishkah, false);
}

const NIRVANA = "5b11f4ce-a62d-471e-81fc-a69a8278c7da";
const DYLAN = "72c536dc-7137-4477-a521-567eeb840fa8";
const busyOnce = new Set<string>();

function busyCatalog(parsed: URL, artist: string, id: string, albums: ReturnType<typeof release>[]): Response {
  if (parsed.pathname === "/ws/2/artist" && !busyOnce.has(artist)) {
    busyOnce.add(artist);
    return new Response(null, { status: 503 });
  }
  if (parsed.pathname === "/ws/2/artist") {
    return Response.json({ artists: [{ id, name: artist, score: 100 }] });
  }
  assert.equal(parsed.pathname, "/ws/2/release-group");
  assert.equal(parsed.searchParams.get("artist"), id);
  return Response.json({ "release-group-count": albums.length, "release-groups": albums });
}

function catalog(parsed: URL, init: RequestInit | undefined): Response {
  const headers = new Headers(init?.headers);
  assert.equal(init?.redirect, "manual");
  assert.equal(headers.get("accept"), "application/json");
  assert.equal(headers.get("user-agent"), "RadioDays/0.1 ( https://github.com/PanamaDonne/radio-days )");
  assert.equal(parsed.searchParams.get("fmt"), "json");
  assert.equal(parsed.toString().includes("search-token"), false);
  if (parsed.pathname === "/ws/2/artist") {
    assert.match(parsed.searchParams.get("query") ?? "", /Kate Bush/);
    return Response.json({ artists: [{ id: KATE, name: "Kate Bush", score: 100 }] });
  }
  assert.equal(parsed.pathname, "/ws/2/release-group");
  assert.equal(parsed.searchParams.get("artist"), KATE);
  assert.equal(parsed.searchParams.get("type"), "album");
  return Response.json(GROUPS);
}

const FALL_ID = "9c9f1380-2516-4fc7-80c4-8a29b2f2c7a1";

function fallCatalog(parsed: URL): Response {
  if (parsed.pathname === "/ws/2/artist") {
    return Response.json({ artists: [{ id: FALL_ID, name: "The Fall", score: 100 }] });
  }
  assert.equal(parsed.pathname, "/ws/2/release-group");
  assert.equal(parsed.searchParams.get("artist"), FALL_ID);
  return Response.json({
    "release-group-count": 3,
    "release-groups": [
      release("Live at the Witch Trials", "1979-03-16", []),
      release("Hex Enduction Hour", "1982-03-08", []),
      release("This Nation's Saving Grace", "1985-09-23", []),
    ],
  });
}

function page(url: string): Response {
  const parsed = new URL(url);
  assert.equal(parsed.hostname, "musicbrainz.org");
  assert.equal(parsed.pathname === "/ws/2/artist" || parsed.pathname === "/ws/2/release-group", true);
  if (parsed.pathname === "/ws/2/artist") {
    return Response.json({ artists: [{ id: KATE, name: "Kate Bush", score: 100 }] });
  }
  const offset = parsed.searchParams.get("offset");
  if (offset === "0") {
    const rows = Array.from({ length: 99 }, (_value, index) => release(`Live ${index}`, "1980-01-02", ["Live"]));
    rows.push(release("Hounds of Love", "1985-07-30", []));
    return Response.json({ "release-group-count": 101, "release-groups": rows });
  }
  assert.equal(offset, "100");
  return Response.json({ "release-group-count": 101, "release-groups": [release("The Kick Inside", "1978-01-12", [])] });
}

const CATALOG_AGENT = "RadioDays/0.1 ( https://github.com/PanamaDonne/radio-days )";

test("catalog requests are paced, name a contact, and read past 300 release groups", async () => {
  const id = "22222222-2222-2222-2222-222222222222";
  const calls: number[] = [];
  const agents: string[] = [];
  const found = await studioAlbum("Wide Artist", "latest", async (url, init) => {
    const parsed = new URL(url);
    calls.push(Date.now());
    agents.push(new Headers(init?.headers).get("user-agent") ?? "");
    if (parsed.pathname === "/ws/2/artist") {
      return Response.json({ artists: [{ id, name: "Wide Artist", score: 100 }] });
    }
    const offset = Number(parsed.searchParams.get("offset"));
    const total = 350;
    const count = Math.min(100, total - offset);
    const rows = Array.from({ length: count }, (_value, index) => {
      const number = offset + index;
      return release(number === 349 ? "The Last Studio Album" : `Live ${number}`, number === 349 ? "2024-05-01" : "1980-01-01", number === 349 ? [] : ["Live"]);
    });
    return Response.json({ "release-group-count": total, "release-groups": rows });
  }, publicHost, []);
  assert.equal(found?.title, "The Last Studio Album");
  assert.equal(calls.length, 5);
  for (let index = 1; index < calls.length; index += 1) {
    assert.ok((calls[index] ?? 0) - (calls[index - 1] ?? 0) >= 1000);
  }
  assert.equal(agents.every((agent) => agent === CATALOG_AGENT), true);
});

test("a cleaned artist name must still be the asked name", async () => {
  const name = "N".repeat(81);
  const found = await lookupDiscography(name, async (url) => {
    if (new URL(url).pathname === "/ws/2/artist") {
      return Response.json({ artists: [{ id: NIRVANA, name, score: 100 }] });
    }
    return Response.json({ "release-group-count": 1, "release-groups": [release("Debut", "1970-01-01", [])] });
  }, publicHost, []);
  assert.equal(found, "unavailable");
});

test("an artist id that is not a UUID is not used", async () => {
  const urls: string[] = [];
  const found = await lookupDiscography("Nirvana", async (url) => {
    urls.push(url);
    const parsed = new URL(url);
    if (parsed.pathname === "/ws/2/artist") {
      return Response.json({
        artists: [
          { id: "not-a-uuid", name: "Nirvana", score: 100 },
          { id: NIRVANA, name: "Nirvana", score: 96 },
        ],
      });
    }
    assert.equal(parsed.searchParams.get("artist"), NIRVANA);
    return Response.json({ "release-group-count": 1, "release-groups": [release("Bleach", "1989-06-15", [])] });
  }, publicHost, []);
  assert.equal(found !== null && found !== "unavailable" && found.albums[0]?.title, "Bleach");
  assert.equal(urls.some((url) => url.includes("not-a-uuid")), false);
  assert.equal(readCatalogArtist({ artists: [{ id: "not-a-uuid", name: "Nirvana", score: 100 }] }, "Nirvana"), null);
});

test("REM matches the catalog artist R.E.M. and a different name does not", async () => {
  const id = "33333333-3333-4333-8333-333333333333";
  assert.deepEqual(readCatalogArtist({ artists: [{ id, name: "R.E.M.", score: 100 }] }, "REM"), { id, name: "R.E.M." });
  assert.deepEqual(readCatalogArtist({ artists: [{ id, name: "a-ha", score: 100 }] }, "aha"), { id, name: "a-ha" });
  assert.equal(readCatalogArtist({ artists: [{ id, name: "R.E.M.", score: 94 }] }, "REM"), null);
  assert.equal(readCatalogArtist({ artists: [{ id, name: "Viking", score: 100 }] }, "REM"), null);
  const found = await lookupDiscography("REM", async (url) => {
    const parsed = new URL(url);
    if (parsed.pathname === "/ws/2/artist") {
      return Response.json({ artists: [{ id, name: "R.E.M.", score: 100 }] });
    }
    return Response.json({ "release-group-count": 1, "release-groups": [release("Murmur", "1983-04-12", [])] });
  }, publicHost, []);
  assert.equal(found !== null && found !== "unavailable" && found.artist, "R.E.M.");
});

test("fuzzy catalog matching does not accept a different title", () => {
  const hounds: CatalogAlbum = { title: "Hounds of Love", released: "1985-07-30", studio: true };
  assert.equal(matchCatalogTitle([hounds], "Sounds of Love"), null);
});

test("Sounds of Love does not play Hounds of Love", async () => {
  const queries: string[] = [];
  const heard = await replyTo("Play Sounds of Love by Kate Bush", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", title: "Sounds of Love", artist: "Kate Bush" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") {
      if (parsed.pathname === "/ws/2/artist") return Response.json({ artists: [{ id: KATE, name: "Kate Bush", score: 100 }] });
      return Response.json(GROUPS);
    }
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    queries.push(query);
    if (query.includes("Hounds of Love")) {
      return Response.json({ results: [{ title: "Hounds of Love - Album by Kate Bush", content: "1985.", url: HOUNDS }] });
    }
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost: publicHost });
  assert.equal(queries.some((query) => query.includes("Hounds of Love")), false);
  assert.equal(heard.startedUrl, undefined);
  assert.equal(heard.startedUrl === HOUNDS, false);
});

test("a catalog host on a private address does not play a Spotify album", async () => {
  let calls = 0;
  const queries: string[] = [];
  const heard = await replyTo("Play the latest Nirvana album", config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Nirvana", when: "latest" }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") {
      calls += 1;
      if (parsed.pathname === "/ws/2/artist") return Response.json({ artists: [{ id: NIRVANA, name: "Nirvana", score: 100 }] });
      return Response.json({ "release-group-count": 1, "release-groups": [release("Bleach", "1989-06-15", [])] });
    }
    if (!url.includes("/search")) throw new Error("opened");
    queries.push(parsed.searchParams.get("q") ?? "");
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost: async () => ["10.1.2.3"] });
  assert.equal(calls, 0);
  assert.equal(queries.length, 1);
  assert.equal(heard.startedUrl, undefined);
});

test("an unusable catalog reply does not play a Spotify album", async () => {
  await catalogDoesNotPlay("first", (parsed) => {
    if (parsed.pathname === "/ws/2/artist") {
      return new Response(JSON.stringify({ artists: [{ id: NIRVANA, name: "Nirvana", score: 100 }] }), {
        status: 200,
        headers: { "content-type": "text/plain" },
      });
    }
    return Response.json({ "release-group-count": 1, "release-groups": [release("Bleach", "1989-06-15", [])] });
  });
  await catalogDoesNotPlay("latest", (parsed) => {
    if (parsed.pathname === "/ws/2/artist") return Response.json({ artists: [{ id: NIRVANA, name: "Nirvana", score: 100 }] });
    return Response.json({ "release-group-count": 4 });
  });
  await catalogDoesNotPlay("first", (parsed) => {
    if (parsed.pathname === "/ws/2/artist") return Response.json({ artists: [{ id: NIRVANA, name: "Nirvana", score: 100 }] });
    const offset = parsed.searchParams.get("offset");
    if (offset === "0") {
      const rows = Array.from({ length: 100 }, (_value, index) => release(`Live ${index}`, "1990-01-01", ["Live"]));
      return Response.json({ "release-group-count": 150, "release-groups": rows });
    }
    return new Response(JSON.stringify({ "release-group-count": 150, "release-groups": [release("In Utero", "1993-09-21", [])] }), {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
  });
  await catalogDoesNotPlay("first", () => Response.json({ artists: [] }));
  await catalogDoesNotPlay("latest", () => Response.json({ artists: [{ id: NIRVANA, name: "Nirvana", score: 80 }] }));
  await catalogDoesNotPlay("first", () => Response.json({ artists: [{ id: NIRVANA, name: "Nirvana Tribute", score: 100 }] }));
});

async function catalogDoesNotPlay(
  when: "first" | "latest",
  catalogReply: (parsed: URL) => Response,
  lookupHost: StationLookup = publicHost,
): Promise<void> {
  const bleach = `https://open.spotify.com/album/${"n".repeat(22)}`;
  const wishkah = `https://open.spotify.com/album/${"w".repeat(22)}`;
  const queries: string[] = [];
  const heard = await replyTo(`Play the ${when} Nirvana album`, config, 0, searchEnv, async (url) => {
    if (url.includes("/chat/completions")) {
      return Response.json({
        choices: [{ message: { content: heardJson({ action: "album", artist: "Nirvana", when }) } }],
        usage: { total_tokens: 4 },
      });
    }
    const parsed = new URL(url);
    if (parsed.hostname === "musicbrainz.org") return catalogReply(parsed);
    if (!url.includes("/search")) throw new Error("opened");
    const query = parsed.searchParams.get("q") ?? "";
    queries.push(query);
    return Response.json({ results: [] });
  }, { playback: { spotifyApp: ready() }, lookupHost });
  assert.equal(queries.length, 1);
  assert.equal(queries[0], '"Nirvana" album spotify');
  assert.equal(heard.startedUrl, undefined);
  assert.equal(heard.text, "I found nothing on the web.");
  assert.equal(heard.startedUrl === wishkah, false);
  assert.equal(heard.startedUrl === bleach, false);
}
