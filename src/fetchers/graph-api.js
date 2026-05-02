/**
 * Instagram Graph API fetcher.
 *
 * Only useful for posts on accounts Evan has Graph API permissions for.
 * For arbitrary posts this will 4xx and the dispatcher moves on.
 *
 * Requires IG_GRAPH_ACCESS_TOKEN. Without it, this fetcher refuses to run.
 */

import { config } from "../config.js";

export const graphApiFetcher = {
  name: "graph-api",

  async fetch(url) {
    if (!config.igGraphAccessToken) {
      throw new Error("IG_GRAPH_ACCESS_TOKEN not set; skipping graph-api");
    }
    // Resolve the post via the oEmbed-on-Graph endpoint, which works for
    // any public post when called with a valid app token.
    const u = new URL("https://graph.facebook.com/v19.0/instagram_oembed");
    u.searchParams.set("url", url);
    u.searchParams.set("access_token", config.igGraphAccessToken);
    u.searchParams.set("fields", "title,author_name,thumbnail_url");

    const res = await fetch(u);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`graph-api ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    return {
      url,
      caption: data.title || "",
      imageUrls: data.thumbnail_url ? [data.thumbnail_url] : [],
      author: data.author_name || null,
      postedAt: null,
      source: "graph-api",
      raw: data,
    };
  },
};
