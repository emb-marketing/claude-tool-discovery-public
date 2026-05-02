/**
 * Facebook Firecrawl fetcher (primary).
 *
 * FB's HTML is heavy with JS-only content; Firecrawl's headless render is
 * the most reliable scraping path. Mirrors the IG firecrawl fetcher in
 * src/fetchers/firecrawl.js but with FB-specific selectors.
 */

import FirecrawlApp from "@mendable/firecrawl-js";
import * as cheerio from "cheerio";

import { config } from "../../config.js";

let _client = null;
function client() {
  if (_client) return _client;
  if (!config.firecrawlApiKey) {
    throw new Error("FIRECRAWL_API_KEY not set");
  }
  _client = new FirecrawlApp({ apiKey: config.firecrawlApiKey });
  return _client;
}

async function withRetry(fn, { tries = 3, baseMs = 600 } = {}) {
  let lastErr;
  for (let i = 0; i < tries; i++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const status = err?.statusCode || err?.response?.status;
      if (status && status !== 429 && status < 500) throw err;
      const wait = baseMs * 2 ** i + Math.random() * 200;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

function extractDescription(markdown, html) {
  if (markdown && markdown.trim().length > 30) {
    return markdown.trim().slice(0, 4000);
  }
  if (html) {
    const $ = cheerio.load(html);
    const og = $('meta[property="og:description"]').attr("content");
    if (og && og.length > 0) return og;
    const desc = $('meta[name="description"]').attr("content");
    if (desc && desc.length > 0) return desc;
  }
  return "";
}

function extractTitle(html) {
  if (!html) return null;
  const $ = cheerio.load(html);
  return (
    $('meta[property="og:title"]').attr("content") ||
    $("title").text() ||
    null
  );
}

function extractAuthor(html) {
  if (!html) return null;
  const $ = cheerio.load(html);
  // FB sometimes leaves a Page name in og:title, e.g. "<author> | Facebook"
  const ogTitle = $('meta[property="og:title"]').attr("content") || "";
  const m = ogTitle.match(/^(.+?)\s*[|–-]\s*Facebook/i);
  if (m) return m[1].trim();
  return null;
}

function extractImages(html) {
  if (!html) return [];
  const $ = cheerio.load(html);
  const urls = new Set();
  $('meta[property="og:image"]').each((_, el) => {
    const v = $(el).attr("content");
    if (v) urls.add(v);
  });
  return [...urls].slice(0, 4);
}

export const fbFirecrawlFetcher = {
  name: "fb-firecrawl",

  async fetch(url) {
    const result = await withRetry(() =>
      client().scrape(url, {
        formats: ["markdown", "html"],
        onlyMainContent: false,
        timeout: 30_000,
      })
    );

    const data = result?.data || result;
    const markdown = data?.markdown || "";
    const html = data?.html || "";

    const description = extractDescription(markdown, html);
    const title = extractTitle(html);

    return {
      url,
      caption: description || "",
      title,
      description,
      transcript: null,
      durationSec: null,
      imageUrls: extractImages(html),
      author: extractAuthor(html),
      postedAt: null,
      kind: "facebook",
      source: "fb-firecrawl",
      raw: { markdown_len: markdown.length, html_len: html.length },
    };
  },
};
