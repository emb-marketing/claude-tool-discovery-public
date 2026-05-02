/**
 * Claude vision OCR.
 *
 * Used when the caption is sparse and we suspect the post's text content
 * lives inside the images (very common for IG carousels and "tip cards"
 * style posts). Sends up to 3 image URLs to the Anthropic Messages API
 * and asks Claude to extract any visible text — handles, URLs, code,
 * package names — verbatim.
 *
 * Cached by SHA-256(url + image-list) for 7 days; OCR is the most
 * expensive step in the pipeline.
 */

import Anthropic from "@anthropic-ai/sdk";

import { config } from "../config.js";
import { withCache } from "../cache/disk.js";

let _client = null;
function client() {
  if (_client) return _client;
  if (!config.anthropicApiKey) {
    throw new Error("ANTHROPIC_API_KEY not set");
  }
  _client = new Anthropic({ apiKey: config.anthropicApiKey });
  return _client;
}

const SYSTEM = [
  "You extract text from social media post images.",
  "Return ONLY the visible text in the image — handles, URLs, code, package names, captions, headers — verbatim.",
  "Do not summarize. Do not interpret. Do not add commentary.",
  "If multiple images are sent, separate each image's text with a single line `---`.",
  "If an image has no readable text, output exactly `(no text)` for that image.",
].join(" ");

/**
 * @param {string[]} imageUrls — up to 3 image URLs from the IG post
 * @returns {Promise<string[]>} — one string per input image, in order
 */
export async function ocrImages(imageUrls) {
  if (!Array.isArray(imageUrls) || imageUrls.length === 0) return [];

  const slice = imageUrls.slice(0, 3);
  const cacheKey = slice.join("|");

  return withCache("ocr", cacheKey, config.cacheTtl.ocr, async () => {
    const content = [];
    for (const url of slice) {
      content.push({
        type: "image",
        source: { type: "url", url },
      });
    }
    content.push({
      type: "text",
      text: "Extract any visible text from each image, in order, separated by `---`.",
    });

    const resp = await client().messages.create({
      model: config.ocrModel,
      max_tokens: 1500,
      system: SYSTEM,
      messages: [{ role: "user", content }],
    });

    const text = resp.content
      .filter((b) => b.type === "text")
      .map((b) => b.text)
      .join("\n");

    return text
      .split(/\n?---\n?/)
      .map((s) => s.trim())
      .filter((s) => s !== "(no text)" && s.length > 0);
  });
}
