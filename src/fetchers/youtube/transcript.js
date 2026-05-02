/**
 * YouTube transcript fetcher (primary).
 *
 * Uses the `youtube-transcript` npm package, which scrapes the InnerTube
 * captions endpoint with no API key. Works on most public videos that
 * have either manual or auto-generated captions. Fails on:
 *   - private / unlisted videos
 *   - videos with captions disabled
 *   - geo-restricted videos (when called from blocked region)
 *   - some music / VEVO content with caption locks
 *
 * On failure, the dispatcher falls through to the yt-dlp secondary
 * (if installed) and the oEmbed metadata fetcher.
 */

import { YoutubeTranscript } from "youtube-transcript";

import { parseYouTubeUrl } from "../../url-kind.js";

/**
 * Join the per-cue transcript responses into a single normalized string.
 * Drops cues that are pure non-speech markers ("[Music]", "[Applause]").
 */
function joinTranscript(cues) {
  if (!Array.isArray(cues)) return "";
  const parts = [];
  for (const c of cues) {
    if (!c || typeof c.text !== "string") continue;
    const t = c.text.trim();
    if (!t) continue;
    if (/^\[(music|applause|laughter|background noise)\]$/i.test(t)) continue;
    parts.push(t);
  }
  // Cap to ~32k chars so a 3-hour podcast doesn't blow the context budget
  // of downstream LLM calls. The extractor only needs enough text to find
  // explicit references; truncation past this is fine.
  return parts.join(" ").replace(/\s+/g, " ").slice(0, 32_000);
}

export const youtubeTranscriptFetcher = {
  name: "youtube-transcript",

  async fetch(url) {
    const parsed = parseYouTubeUrl(url);
    if (!parsed) {
      throw new Error(`youtube-transcript: could not parse video id from ${url}`);
    }
    const cues = await YoutubeTranscript.fetchTranscript(parsed.videoId);
    const transcript = joinTranscript(cues);
    if (!transcript) {
      throw new Error(`youtube-transcript: empty transcript for ${parsed.videoId}`);
    }

    return {
      url,
      caption: "",
      title: null,
      description: null,
      transcript,
      durationSec: cues.length > 0
        ? Math.round((cues[cues.length - 1].offset + cues[cues.length - 1].duration) / 1000)
        : null,
      imageUrls: [],
      author: null,
      postedAt: null,
      kind: "youtube",
      source: "youtube-transcript",
      raw: { cueCount: cues.length, lang: cues[0]?.lang || null },
    };
  },
};
