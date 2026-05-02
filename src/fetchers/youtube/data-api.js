/**
 * YouTube Data API v3 fetcher (optional metadata enrichment).
 *
 * Refuses to run unless YOUTUBE_API_KEY is set. When available, returns the
 * full description (oEmbed truncates) and ISO 8601 duration. The full
 * description is high-signal — creators frequently put the GitHub repo URL
 * in the first line of the description, not in the title or transcript.
 */

import { config } from "../../config.js";
import { parseYouTubeUrl } from "../../url-kind.js";

const ENDPOINT = "https://www.googleapis.com/youtube/v3/videos";

/**
 * Convert ISO 8601 duration ("PT1H23M45S") to seconds.
 * Returns null on parse failure.
 */
function parseIsoDuration(iso) {
  if (typeof iso !== "string") return null;
  const m = iso.match(/^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/);
  if (!m) return null;
  const h = Number(m[1] || 0);
  const min = Number(m[2] || 0);
  const s = Number(m[3] || 0);
  return h * 3600 + min * 60 + s;
}

export const youtubeDataApiFetcher = {
  name: "youtube-data-api",

  async fetch(url) {
    if (!config.youtubeApiKey) {
      throw new Error("YOUTUBE_API_KEY not set; skipping youtube-data-api");
    }
    const parsed = parseYouTubeUrl(url);
    if (!parsed) {
      throw new Error(`youtube-data-api: could not parse video id from ${url}`);
    }

    const u = new URL(ENDPOINT);
    u.searchParams.set("id", parsed.videoId);
    u.searchParams.set("part", "snippet,contentDetails");
    u.searchParams.set("key", config.youtubeApiKey);

    const res = await fetch(u);
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`youtube-data-api ${res.status}: ${body.slice(0, 200)}`);
    }
    const data = await res.json();
    const item = data.items?.[0];
    if (!item) {
      throw new Error(`youtube-data-api: no video found for ${parsed.videoId}`);
    }

    const sn = item.snippet || {};
    const cd = item.contentDetails || {};

    return {
      url,
      caption: "",
      title: sn.title || null,
      description: sn.description || null,
      transcript: null,
      durationSec: parseIsoDuration(cd.duration),
      imageUrls: sn.thumbnails?.high?.url ? [sn.thumbnails.high.url] : [],
      author: sn.channelTitle || null,
      postedAt: sn.publishedAt || null,
      kind: "youtube",
      source: "youtube-data-api",
      raw: { id: parsed.videoId, channelId: sn.channelId },
    };
  },
};
