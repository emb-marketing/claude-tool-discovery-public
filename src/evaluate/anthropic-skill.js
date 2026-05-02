/**
 * Evaluate an Anthropic skill page (anthropic.com / docs / claude.ai).
 *
 * No structured API for this — we fetch the page HTML and pull a
 * description out. Quality flags are minimal because Anthropic-hosted
 * pages are inherently first-party.
 */

import * as cheerio from "cheerio";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";

export async function evaluateAnthropicSkill(url) {
  return withCache("anthropic-skill", url, config.cacheTtl.githubMeta, async () => {
    const res = await fetch(url, {
      headers: {
        "user-agent": "claude-tool-discovery/0.1",
        accept: "text/html",
      },
    });
    if (!res.ok) {
      throw new Error(`anthropic-skill ${res.status} for ${url}`);
    }
    const html = await res.text();
    const $ = cheerio.load(html);

    const title =
      $('meta[property="og:title"]').attr("content") ||
      $("title").text() ||
      "";
    const summary =
      $('meta[property="og:description"]').attr("content") ||
      $('meta[name="description"]').attr("content") ||
      "";

    return {
      kind: "anthropic-skill",
      url,
      name: title.trim().slice(0, 140),
      summary: summary.trim().slice(0, 400),
      provenance: {
        firstParty: true,
      },
      readmeExcerpt: "",
      installSnippet: null,
      qualityFlags: [],
    };
  });
}
