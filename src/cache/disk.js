/**
 * Simple disk cache. Keys hashed with SHA-256, payloads stored as JSON
 * with an embedded timestamp. TTL enforced on read.
 *
 * Not a database — just enough to avoid re-scraping the same IG post or
 * re-fetching the same GitHub repo metadata within a short window.
 */

import {
  createHash,
} from "node:crypto";
import {
  mkdir,
  readFile,
  writeFile,
} from "node:fs/promises";
import { join } from "node:path";

import { config } from "../config.js";

function keyToPath(namespace, key) {
  const h = createHash("sha256").update(key).digest("hex");
  return join(config.cacheDir, namespace, `${h}.json`);
}

/**
 * @param {string} namespace — e.g. "ig-fetch", "github-meta"
 * @param {string} key       — usually a URL
 * @param {number} ttlMs
 * @returns {Promise<unknown | null>} — null if missing or stale
 */
export async function readCache(namespace, key, ttlMs) {
  try {
    const path = keyToPath(namespace, key);
    const raw = await readFile(path, "utf8");
    const { ts, payload } = JSON.parse(raw);
    if (typeof ts !== "number") return null;
    if (Date.now() - ts > ttlMs) return null;
    return payload;
  } catch {
    return null;
  }
}

/**
 * @param {string} namespace
 * @param {string} key
 * @param {unknown} payload
 */
export async function writeCache(namespace, key, payload) {
  const path = keyToPath(namespace, key);
  await mkdir(join(config.cacheDir, namespace), { recursive: true });
  await writeFile(
    path,
    JSON.stringify({ ts: Date.now(), payload }, null, 2),
    "utf8"
  );
}

/**
 * Convenience wrapper. Calls `loader()` only if the cache misses.
 */
export async function withCache(namespace, key, ttlMs, loader) {
  const hit = await readCache(namespace, key, ttlMs);
  if (hit !== null) return hit;
  const fresh = await loader();
  await writeCache(namespace, key, fresh);
  return fresh;
}
