/**
 * YouTube yt-dlp fetcher (optional secondary).
 *
 * Detects the `yt-dlp` binary on PATH (probed once per process). If present,
 * uses it to fetch video metadata + auto-caption transcript via JSON output.
 * If not present, this fetcher refuses to run and the dispatcher moves on.
 *
 * yt-dlp is the most reliable backend for hard cases (geo-restricted,
 * age-gated, auto-caption-only) but it's an external binary, never auto-
 * installed. Users opt in by `brew install yt-dlp` (or pip).
 *
 * Safety:
 *   - spawn(argv array, no shell) — same pattern as src/audit/clone.js.
 *   - URL is reconstructed from the validated 11-char video id, not the
 *     raw user input, so even an attacker-controlled URL can't smuggle
 *     extra argv.
 *   - Hard timeout (15s default). Child killed on timeout.
 *   - stdout buffered with a hard cap (1 MiB) to prevent runaway growth.
 */

import { spawn } from "node:child_process";

import { parseYouTubeUrl } from "../../url-kind.js";
import { config } from "../../config.js";

const STDOUT_CAP = 1024 * 1024;
const DEFAULT_TIMEOUT_MS = 15_000;

let _ytDlpPath = undefined; // undefined = not probed; null = not present; string = path

/**
 * Probe for yt-dlp once per process. Uses `which`, no shell.
 */
async function ytDlpPath() {
  if (_ytDlpPath !== undefined) return _ytDlpPath;
  try {
    const path = await new Promise((resolve, reject) => {
      const child = spawn("which", ["yt-dlp"], { stdio: ["ignore", "pipe", "ignore"] });
      let buf = "";
      child.stdout.on("data", (chunk) => { buf += chunk.toString(); });
      child.on("error", reject);
      child.on("close", (code) => {
        if (code === 0) resolve(buf.trim());
        else reject(new Error(`which yt-dlp exit ${code}`));
      });
    });
    _ytDlpPath = path || null;
  } catch {
    _ytDlpPath = null;
  }
  return _ytDlpPath;
}

/**
 * Run yt-dlp with the given argv, capped stdout, hard timeout. Returns
 * { stdout, stderr, code } on completion (any exit code). Throws on spawn
 * failure or timeout.
 */
function runYtDlp(argv, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("yt-dlp", argv, {
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let truncated = false;
    let timedOut = false;

    child.stdout.on("data", (chunk) => {
      if (stdout.length >= STDOUT_CAP) {
        truncated = true;
        return;
      }
      stdout += chunk.toString("utf8");
      if (stdout.length > STDOUT_CAP) {
        stdout = stdout.slice(0, STDOUT_CAP);
        truncated = true;
        try { child.kill("SIGKILL"); } catch { /* ignore */ }
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
      if (stderr.length > 8192) stderr = stderr.slice(-8192);
    });

    const t = setTimeout(() => {
      timedOut = true;
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
    }, timeoutMs);
    t.unref?.();

    child.on("error", (err) => {
      clearTimeout(t);
      reject(err);
    });
    child.on("close", (code) => {
      clearTimeout(t);
      if (timedOut) {
        reject(new Error(`yt-dlp timeout after ${timeoutMs}ms`));
        return;
      }
      resolve({ stdout, stderr, code, truncated });
    });
  });
}

/**
 * Parse yt-dlp's --write-auto-subs --skip-download JSON output.
 * yt-dlp emits a single JSON object per video on stdout when invoked with -j.
 *
 * Subtitle text is in `automatic_captions[<lang>]` or `subtitles[<lang>]` —
 * each is an array of { ext, url } entries; we don't actually fetch those
 * files (would require a second HTTP call). Instead we fall back to the
 * description as the primary text signal, which is what most YT
 * "show-notes" style creators put GitHub URLs in.
 */
function parseYtDlpJson(stdout) {
  const trimmed = stdout.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // -j sometimes emits multiple JSON lines on playlists; take the first.
    const firstLine = trimmed.split("\n")[0];
    try { return JSON.parse(firstLine); } catch { return null; }
  }
}

export const youtubeYtDlpFetcher = {
  name: "youtube-yt-dlp",

  async fetch(url) {
    const parsed = parseYouTubeUrl(url);
    if (!parsed) {
      throw new Error(`youtube-yt-dlp: could not parse video id from ${url}`);
    }

    const path = await ytDlpPath();
    if (!path) {
      throw new Error("yt-dlp binary not on PATH; skipping youtube-yt-dlp");
    }

    // Reconstruct canonical URL from validated id — never pass user input.
    const safeUrl = `https://www.youtube.com/watch?v=${parsed.videoId}`;

    const { stdout, stderr, code } = await runYtDlp([
      "-j", // dump JSON
      "--no-playlist",
      "--no-warnings",
      "--skip-download",
      safeUrl,
    ]);

    if (code !== 0) {
      throw new Error(`yt-dlp exit ${code}: ${stderr.slice(0, 200)}`);
    }
    const meta = parseYtDlpJson(stdout);
    if (!meta) {
      throw new Error("yt-dlp: could not parse JSON output");
    }

    if (config.verbose) {
      console.error(`[fetcher] youtube-yt-dlp succeeded for ${parsed.videoId}`);
    }

    return {
      url,
      caption: "",
      title: meta.title || null,
      description: meta.description || null,
      transcript: null, // would need a second HTTP fetch to the subtitle URL
      durationSec: typeof meta.duration === "number" ? meta.duration : null,
      imageUrls: meta.thumbnail ? [meta.thumbnail] : [],
      author: meta.uploader || meta.channel || null,
      postedAt: meta.upload_date || null,
      kind: "youtube",
      source: "youtube-yt-dlp",
      raw: { id: parsed.videoId },
    };
  },
};
