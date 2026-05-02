/**
 * Facebook oEmbed fetcher.
 *
 * The plugins/post and plugins/video oEmbed endpoints are deprecated for
 * unauthenticated calls (Meta now requires an app token for the official
 * Graph oEmbed). We still try the legacy endpoints first because they
 * occasionally work for older public content. If they 4xx, the dispatcher
 * moves on.
 *
 * No auth. Failure is silent.
 */

import { parseFacebookUrl } from "../../url-kind.js";

const POST_ENDPOINT = "https://www.facebook.com/plugins/post/oembed.json";
const VIDEO_ENDPOINT = "https://www.facebook.com/plugins/video/oembed.json";

export const fbOembedFetcher = {
  name: "fb-oembed",

  async fetch(url) {
    const parsed = parseFacebookUrl(url);
    const isVideo = parsed && (parsed.kind === "video" || parsed.kind === "watch" || parsed.kind === "reel");
    const endpoint = isVideo ? VIDEO_ENDPOINT : POST_ENDPOINT;

    const u = new URL(endpoint);
    u.searchParams.set("url", url);

    const res = await fetch(u, {
      headers: {
        "user-agent": "Mozilla/5.0 (compatible; claude-tool-discovery/0.4)",
      },
    });
    if (!res.ok) {
      throw new Error(`fb-oembed ${res.status}: ${res.statusText}`);
    }
    const data = await res.json();

    return {
      url,
      caption: data.title || "",
      title: data.title || null,
      description: data.title || null,
      transcript: null,
      durationSec: null,
      imageUrls: data.thumbnail_url ? [data.thumbnail_url] : [],
      author: data.author_name || null,
      postedAt: null,
      kind: "facebook",
      source: "fb-oembed",
      raw: data,
    };
  },
};
