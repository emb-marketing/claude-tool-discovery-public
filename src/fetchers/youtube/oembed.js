/**
 * YouTube oEmbed fetcher (metadata).
 *
 * Public, unauthenticated, very stable. Returns title, author (channel name),
 * thumbnail. Always tried because even when the transcript fetcher succeeds,
 * the title is still useful signal for the extractor / inferencer (titles
 * often contain the explicit "github.com/foo/bar" reference the user is
 * linking to).
 */

const ENDPOINT = "https://www.youtube.com/oembed";

export const youtubeOembedFetcher = {
  name: "youtube-oembed",

  async fetch(url) {
    const u = new URL(ENDPOINT);
    u.searchParams.set("url", url);
    u.searchParams.set("format", "json");

    const res = await fetch(u, {
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; claude-tool-discovery/0.4)",
      },
    });
    if (!res.ok) {
      throw new Error(`youtube-oembed ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();

    return {
      url,
      caption: "",
      title: data.title || null,
      description: null,
      transcript: null,
      durationSec: null,
      imageUrls: data.thumbnail_url ? [data.thumbnail_url] : [],
      author: data.author_name || null,
      postedAt: null,
      kind: "youtube",
      source: "youtube-oembed",
      raw: data,
    };
  },
};
