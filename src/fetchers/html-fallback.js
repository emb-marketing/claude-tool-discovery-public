/**
 * Last-resort HTML scrape. Direct fetch + cheerio. Fragile by design —
 * IG's HTML structure changes often. Lives here so the system degrades
 * to *something* when Firecrawl is down and the user has no Graph token.
 *
 * Pulls only what's in og:* meta tags. Doesn't try to render JS, doesn't
 * follow GraphQL endpoints, doesn't pretend to scrape carousels.
 */

import * as cheerio from "cheerio";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

export const htmlFallbackFetcher = {
  name: "html-fallback",

  async fetch(url) {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        "accept": "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.9",
      },
      redirect: "follow",
    });

    if (!res.ok) {
      throw new Error(`html-fallback ${res.status}: ${res.statusText}`);
    }

    const html = await res.text();
    const $ = cheerio.load(html);

    const caption =
      $('meta[property="og:description"]').attr("content") ||
      $('meta[name="description"]').attr("content") ||
      "";

    const imageUrls = [];
    $('meta[property="og:image"]').each((_, el) => {
      const v = $(el).attr("content");
      if (v) imageUrls.push(v);
    });

    const ogTitle = $('meta[property="og:title"]').attr("content") || "";
    const author = ogTitle.match(/^([^()]*?)\s+on Instagram/)?.[1]?.trim() || null;

    return {
      url,
      caption,
      imageUrls: imageUrls.slice(0, 4),
      author,
      postedAt: null,
      source: "html-fallback",
      raw: { length: html.length },
    };
  },
};
