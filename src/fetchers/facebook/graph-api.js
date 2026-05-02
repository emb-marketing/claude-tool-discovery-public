/**
 * Facebook Graph API fetcher (opt-in, disabled by default).
 *
 * Wired but disabled in the FETCHER_CHAINS map until coverage measurement
 * shows scraping (Firecrawl + oEmbed + HTML) misses too many target URLs.
 * To enable:
 *   1) Set FB_GRAPH_ACCESS_TOKEN in .env (page-scoped or app token).
 *   2) Add `fbGraphApiFetcher` to the facebook chain in fetchers/index.js.
 *
 * Without the token, this fetcher refuses to run.
 *
 * Note: Graph API access for arbitrary public posts requires Meta app
 * review (Page Public Content Access permission). For your own Page
 * content the page-scoped token is enough.
 */

import { config } from "../../config.js";
import { parseFacebookUrl } from "../../url-kind.js";

export const fbGraphApiFetcher = {
  name: "fb-graph-api",

  async fetch(url) {
    if (!config.fbGraphAccessToken) {
      throw new Error("FB_GRAPH_ACCESS_TOKEN not set; skipping fb-graph-api");
    }
    const parsed = parseFacebookUrl(url);
    if (!parsed?.id) {
      throw new Error(`fb-graph-api: could not parse post id from ${url}`);
    }

    const u = new URL(`https://graph.facebook.com/v19.0/${encodeURIComponent(parsed.id)}`);
    u.searchParams.set("fields", "message,from,created_time,permalink_url,attachments");
    u.searchParams.set("access_token", config.fbGraphAccessToken);

    const res = await fetch(u);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`fb-graph-api ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();

    const message = data.message || "";
    const author = data.from?.name || null;

    const imageUrls = [];
    const att = data.attachments?.data?.[0];
    if (att?.media?.image?.src) imageUrls.push(att.media.image.src);

    return {
      url,
      caption: message,
      title: att?.title || null,
      description: message || att?.description || null,
      transcript: null,
      durationSec: null,
      imageUrls,
      author,
      postedAt: data.created_time || null,
      kind: "facebook",
      source: "fb-graph-api",
      raw: { id: parsed.id, kind: parsed.kind },
    };
  },
};
