/**
 * Firecrawl-based fetcher. Primary backend.
 *
 * Firecrawl renders JS, handles auth-walled pages reasonably well, and is
 * already in Evan's stack (key in root .env as FIRECRAWL_API_KEY). We ask
 * for both markdown and html formats so the parser can fall back to HTML
 * regex extraction if markdown is sparse.
 */

import FirecrawlApp from "@mendable/firecrawl-js";
import * as cheerio from "cheerio";

import { config } from "../config.js";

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
      // Only retry on 429 / 5xx; bail fast on 4xx that aren't rate limits.
      if (status && status !== 429 && status < 500) throw err;
      const wait = baseMs * 2 ** i + Math.random() * 200;
      await new Promise((r) => setTimeout(r, wait));
    }
  }
  throw lastErr;
}

function extractCaption(markdown, html) {
  if (markdown) {
    // IG markdown often starts with caption; pull anything before the next
    // big metadata block.
    const trimmed = markdown.trim();
    if (trimmed.length > 30) return trimmed.slice(0, 4000);
  }
  if (html) {
    const $ = cheerio.load(html);
    // Try og:description first — IG sets this to the caption snippet.
    const og = $('meta[property="og:description"]').attr("content");
    if (og && og.length > 0) return og;
    const desc = $('meta[name="description"]').attr("content");
    if (desc && desc.length > 0) return desc;
  }
  return "";
}

function extractImageUrls(html) {
  if (!html) return [];
  const $ = cheerio.load(html);
  const urls = new Set();
  $('meta[property="og:image"]').each((_, el) => {
    const v = $(el).attr("content");
    if (v) urls.add(v);
  });
  $("img").each((_, el) => {
    const src = $(el).attr("src");
    if (src && /\.(jpe?g|png|webp)/i.test(src)) urls.add(src);
  });
  return [...urls].slice(0, 4);
}

function extractAuthor(html) {
  if (!html) return null;
  const $ = cheerio.load(html);
  // og:title on IG often includes "Username on Instagram: ..."
  const ogTitle = $('meta[property="og:title"]').attr("content") || "";
  const m = ogTitle.match(/^([^\s][^()]*?)\s+on Instagram/);
  if (m) return m[1].trim();
  return null;
}

export const firecrawlFetcher = {
  name: "firecrawl",

  async fetch(url) {
    const result = await withRetry(() =>
      client().scrape(url, {
        formats: ["markdown", "html"],
        onlyMainContent: false,
        timeout: 30000,
      })
    );

    // Firecrawl returns the doc directly under `data` in the JS SDK.
    const data = result?.data || result;
    const markdown = data?.markdown || "";
    const html = data?.html || "";

    return {
      url,
      caption: extractCaption(markdown, html),
      imageUrls: extractImageUrls(html),
      author: extractAuthor(html),
      postedAt: null,
      source: "firecrawl",
      raw: { markdown_len: markdown.length, html_len: html.length },
    };
  },
};
