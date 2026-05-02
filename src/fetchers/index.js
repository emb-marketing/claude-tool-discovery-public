/**
 * Media fetcher dispatcher.
 *
 * A Fetcher takes a media URL (Instagram / YouTube / Facebook) and returns
 * a normalized RawPost:
 *
 *   RawPost = {
 *     url:         string,             // canonical URL
 *     caption:     string,             // post caption (may be empty)
 *     title:       string | null,      // YT title, FB post heading
 *     description: string | null,      // YT description, FB long form
 *     transcript:  string | null,      // YT subtitle text (joined)
 *     durationSec: number | null,      // YT/FB video length, if known
 *     imageUrls:   string[],           // 0+ image URLs from the post
 *     author:      string | null,      // @handle / channel / page name
 *     postedAt:    string | null,      // ISO date if known
 *     kind:        "instagram" | "youtube" | "facebook",
 *     source:      string,             // which fetcher produced this
 *     raw:         unknown             // backend-specific payload, for debug
 *   }
 *
 * Each kind has its own ordered fetcher chain (FETCHER_CHAINS). Implementations
 * are tried in order until one returns a usable RawPost (caption / title /
 * description / transcript present, OR ≥1 imageUrl). All errors are caught
 * and logged in verbose mode; the dispatcher only throws if every backend
 * for the kind fails.
 *
 * Rationale: each platform's anti-scraping behavior is different and changes
 * constantly. Wrapping each backend behind this interface lets us swap
 * implementations and reorder fallbacks without touching the rest of the
 * pipeline.
 */

import pLimit from "p-limit";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";

// Instagram fetchers
import { firecrawlFetcher } from "./firecrawl.js";
import { oembedFetcher } from "./oembed.js";
import { graphApiFetcher } from "./graph-api.js";
import { htmlFallbackFetcher } from "./html-fallback.js";

// YouTube fetchers
import { youtubeTranscriptFetcher } from "./youtube/transcript.js";
import { youtubeOembedFetcher } from "./youtube/oembed.js";
import { youtubeDataApiFetcher } from "./youtube/data-api.js";
import { youtubeYtDlpFetcher } from "./youtube/yt-dlp.js";

// Facebook fetchers
import { fbFirecrawlFetcher } from "./facebook/firecrawl.js";
import { fbOembedFetcher } from "./facebook/oembed.js";
import { fbHtmlFallbackFetcher } from "./facebook/html-fallback.js";
// fbGraphApiFetcher is implemented but disabled by default — see plan §FB
// scope. Re-enable by adding it to the facebook chain below.

const limit = pLimit(config.outboundConcurrency);

/**
 * Per-kind ordered fetcher chains. Earlier entries preferred. Each entry
 * must export `{ name: string, fetch(url): Promise<RawPost> }`.
 *
 * IG: graph-api before html-fallback when token is set, otherwise after.
 * The reordering avoids 401 noise on free use without losing the backend
 * when it does work.
 */
const IG_CHAIN = config.igGraphAccessToken
  ? [firecrawlFetcher, oembedFetcher, graphApiFetcher, htmlFallbackFetcher]
  : [firecrawlFetcher, oembedFetcher, htmlFallbackFetcher, graphApiFetcher];

const YT_CHAIN = [
  youtubeTranscriptFetcher,
  youtubeOembedFetcher,
  youtubeYtDlpFetcher,
  youtubeDataApiFetcher,
];

const FB_CHAIN = [
  fbFirecrawlFetcher,
  fbOembedFetcher,
  fbHtmlFallbackFetcher,
  // fbGraphApiFetcher,  // enable when coverage harness shows scraping is insufficient
];

const FETCHER_CHAINS = {
  instagram: IG_CHAIN,
  youtube: YT_CHAIN,
  facebook: FB_CHAIN,
};

/**
 * Cache TTL per kind. Values are stable enough across the day to share
 * a 24-hour TTL by default; tunable via config.
 */
const CACHE_NAMESPACES = {
  instagram: { ns: "ig-fetch", ttl: () => config.cacheTtl.igFetch },
  youtube: { ns: "media-fetch:youtube", ttl: () => config.cacheTtl.youtubeFetch },
  facebook: { ns: "media-fetch:facebook", ttl: () => config.cacheTtl.facebookFetch },
};

/**
 * RawPost is "usable" if any text channel (caption / title / description /
 * transcript) carries content, OR if it has at least one image URL.
 */
function isUsable(raw) {
  if (!raw) return false;
  const textFields = ["caption", "title", "description", "transcript"];
  for (const f of textFields) {
    const v = raw[f];
    if (typeof v === "string" && v.trim().length > 0) return true;
  }
  if (Array.isArray(raw.imageUrls) && raw.imageUrls.length > 0) return true;
  return false;
}

/**
 * Combine partial RawPost results across fetchers. The first usable result
 * "wins" in source labeling, but we layer additional metadata fields from
 * later fetchers when the primary didn't fill them. This is what lets the
 * YT transcript fetcher (which has no title) end up with both transcript
 * AND title in the same RawPost — the oEmbed fetcher's title gets merged.
 *
 * Conservative: we never overwrite a non-empty field with a later result.
 */
function mergeRawPost(primary, augment) {
  if (!primary) return augment;
  if (!augment) return primary;
  const out = { ...primary };
  for (const f of ["title", "description", "transcript", "author", "postedAt", "durationSec"]) {
    if ((out[f] == null || out[f] === "") && augment[f] != null && augment[f] !== "") {
      out[f] = augment[f];
    }
  }
  if ((!out.imageUrls || out.imageUrls.length === 0) && Array.isArray(augment.imageUrls)) {
    out.imageUrls = augment.imageUrls;
  }
  if (!out.caption && augment.caption) out.caption = augment.caption;
  return out;
}

/**
 * @param {string} url
 * @param {"instagram"|"youtube"|"facebook"} kind
 * @param {{ pasteCaption?: string, skipFetchers?: string[] }} opts
 * @returns {Promise<RawPost>}
 */
export async function fetchMedia(url, kind, opts = {}) {
  // --paste-caption escape hatch: skip the network entirely. Works for any
  // kind so the user can always bypass scraping and feed Claude the text
  // directly.
  if (opts.pasteCaption && opts.pasteCaption.length > 0) {
    return {
      url,
      caption: opts.pasteCaption,
      title: null,
      description: null,
      transcript: null,
      durationSec: null,
      imageUrls: [],
      author: null,
      postedAt: null,
      kind,
      source: "paste-caption",
      raw: null,
    };
  }

  const chain = FETCHER_CHAINS[kind];
  if (!chain) {
    throw new Error(`Unsupported media kind for fetcher dispatch: ${kind}`);
  }
  const cacheCfg = CACHE_NAMESPACES[kind];

  return withCache(cacheCfg.ns, url, cacheCfg.ttl(), () =>
    limit(() => attemptFetchers(url, kind, chain, opts))
  );
}

/**
 * Back-compat alias for the v0.3 IG-only signature. Library consumers
 * (and existing tests) calling `fetchPost(url, opts)` continue to work;
 * always dispatches to the Instagram chain.
 */
export async function fetchPost(url, opts = {}) {
  return fetchMedia(url, "instagram", opts);
}

async function attemptFetchers(url, kind, chain, opts) {
  const errors = [];
  const skip = new Set(opts.skipFetchers || []);

  let primary = null;
  for (const fetcher of chain) {
    if (skip.has(fetcher.name)) continue;
    try {
      const raw = await fetcher.fetch(url);
      if (isUsable(raw)) {
        if (config.verbose) {
          console.error(`[fetcher] ${fetcher.name} succeeded for ${url}`);
        }
        if (!primary) {
          primary = raw;
          // For YouTube, the transcript fetcher succeeds but has no title.
          // Continue trying oEmbed/data-api to enrich the metadata fields,
          // but only for the youtube chain — IG/FB pick the first usable
          // result and stop.
          if (kind === "youtube") continue;
          return raw;
        } else {
          primary = mergeRawPost(primary, raw);
        }
      } else {
        errors.push({ fetcher: fetcher.name, reason: "empty result" });
      }
    } catch (err) {
      errors.push({ fetcher: fetcher.name, reason: err?.message || String(err) });
      if (config.verbose) {
        console.error(`[fetcher] ${fetcher.name} failed: ${err?.message}`);
      }
    }
  }

  if (primary) return primary;

  const summary = errors
    .map((e) => `${e.fetcher}: ${e.reason}`)
    .join("; ");
  const hint =
    kind === "youtube"
      ? `Workaround: --paste-caption "<text>", or install yt-dlp for hard cases.`
      : `Workaround: --paste-caption "<text>" to bypass scraping.`;
  throw new Error(`All ${kind} fetchers failed for ${url}. Tried: ${summary}. ${hint}`);
}
