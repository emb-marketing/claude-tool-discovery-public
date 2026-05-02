/**
 * Facebook HTML fallback fetcher.
 *
 * Direct fetch + cheerio meta-tag extraction. Pulls only what's in
 * og:* / meta[name=description] tags. Fragile by design — FB's HTML
 * structure changes often and many pages are gated behind a JS-only
 * "you must log in" wall. When that wall hits, og:description is empty
 * and the fetcher fails through.
 */

import * as cheerio from "cheerio";

const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";

export const fbHtmlFallbackFetcher = {
  name: "fb-html-fallback",

  async fetch(url) {
    const res = await fetch(url, {
      headers: {
        "user-agent": UA,
        accept: "text/html,application/xhtml+xml",
        "accept-language": "en-US,en;q=0.9",
      },
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error(`fb-html-fallback ${res.status}: ${res.statusText}`);
    }

    const html = await res.text();
    const $ = cheerio.load(html);

    const title = $('meta[property="og:title"]').attr("content") || null;
    const description =
      $('meta[property="og:description"]').attr("content") ||
      $('meta[name="description"]').attr("content") ||
      "";

    const imageUrls = [];
    $('meta[property="og:image"]').each((_, el) => {
      const v = $(el).attr("content");
      if (v) imageUrls.push(v);
    });

    let durationSec = null;
    const durStr = $('meta[property="og:video:duration"]').attr("content");
    if (durStr) {
      const n = Number(durStr);
      if (Number.isFinite(n)) durationSec = n;
    }

    let author = null;
    const ogTitleStr = title || "";
    const m = ogTitleStr.match(/^(.+?)\s*[|–-]\s*Facebook/i);
    if (m) author = m[1].trim();

    return {
      url,
      caption: description,
      title,
      description,
      transcript: null,
      durationSec,
      imageUrls: imageUrls.slice(0, 4),
      author,
      postedAt: null,
      kind: "facebook",
      source: "fb-html-fallback",
      raw: { length: html.length },
    };
  },
};
