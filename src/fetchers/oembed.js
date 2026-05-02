/**
 * Instagram public oEmbed fetcher.
 *
 * Note: as of 2026, IG's public oEmbed (api.instagram.com/oembed) is
 * deprecated for unauthenticated callers and the official Graph oEmbed
 * needs an app token. We still try the public endpoint first because it
 * occasionally works for older posts; failure is silent and the dispatcher
 * just moves on to the next backend.
 *
 * If/when IG kills this entirely, this file becomes a stub that always
 * throws — that's fine, the dispatcher tolerates it.
 */

const ENDPOINT = "https://api.instagram.com/oembed/";

export const oembedFetcher = {
  name: "oembed",

  async fetch(url) {
    const u = new URL(ENDPOINT);
    u.searchParams.set("url", url);
    const res = await fetch(u, {
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; claude-tool-discovery/0.1)",
      },
    });
    if (!res.ok) {
      throw new Error(`oEmbed ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();
    return {
      url,
      caption: data.title || "",
      imageUrls: data.thumbnail_url ? [data.thumbnail_url] : [],
      author: data.author_name || null,
      postedAt: null,
      source: "oembed",
      raw: data,
    };
  },
};
