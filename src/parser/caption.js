/**
 * Caption parser. Currently a thin pass — the heavy lifting (regex
 * extraction) lives in src/extract/explicit.js. This module's job is to
 * hand the Extractor and the Inferencer a single block of clean text
 * (caption + OCR output).
 *
 * Future: detect language, strip emoji noise, surface @-mentions for the
 * inferencer's search query.
 */

const SPARSE_THRESHOLD = 30;

export function isSparseCaption(caption) {
  if (!caption || typeof caption !== "string") return true;
  return caption.trim().length < SPARSE_THRESHOLD;
}

export function captionMentionsLink(caption) {
  if (!caption) return false;
  return /\b(https?:\/\/|github\.com|npmjs\.com|claude\.ai|anthropic\.com|mcp:\/\/)/i.test(
    caption
  );
}

/**
 * Combine the textual fields of a RawPost (caption + optional title /
 * description / transcript) plus any OCR output into a single text blob
 * for the Extractor / Inferencer.
 *
 * Accepts either a RawPost object or a raw caption string for back-compat
 * with the v0.3 IG-only signature `combinedText(captionString, ocrTexts)`.
 *
 * @param {string | { caption?: string, title?: string|null, description?: string|null, transcript?: string|null }} postOrCaption
 * @param {string[] | null} ocrTexts
 * @returns {string}
 */
export function combinedText(postOrCaption, ocrTexts) {
  const parts = [];

  if (typeof postOrCaption === "string") {
    if (postOrCaption.trim()) parts.push(postOrCaption.trim());
  } else if (postOrCaption && typeof postOrCaption === "object") {
    // Order matters for the inferencer: titles + descriptions first (they
    // tend to carry the keyword signal), then caption, then transcript
    // (which is long but lower signal-per-token).
    const fields = ["title", "description", "caption", "transcript"];
    for (const f of fields) {
      const v = postOrCaption[f];
      if (typeof v === "string" && v.trim()) parts.push(v.trim());
    }
  }

  if (Array.isArray(ocrTexts)) {
    for (const t of ocrTexts) {
      if (t && t.trim()) parts.push(t.trim());
    }
  }

  return parts.join("\n\n");
}

/**
 * Pull @-handles for downstream search. Useful when the inferencer needs
 * to weight by author identity.
 */
export function extractHandles(text) {
  if (!text) return [];
  const out = new Set();
  for (const match of text.matchAll(/(?:^|\s)@([A-Za-z0-9_.]{2,30})\b/g)) {
    out.add(match[1]);
  }
  return [...out];
}
