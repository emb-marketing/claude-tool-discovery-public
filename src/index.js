/**
 * claude-tool-discovery — public library entrypoint.
 *
 * `discoverFromUrl(url, opts)` is the only function the CLI (and any
 * future Telegram handler) needs. It detects the URL kind, runs the
 * pipeline, and either:
 *   - emits a report-only Markdown file (default — back-compat for
 *     batch / scripted use), OR
 *   - opens the v0.2 interactive flow (Q&A → plan → approval →
 *     execution → annotated report) when `opts.interactive` is true.
 *
 * URL kinds:
 *   - Instagram URL → full pipeline (Fetcher → Parser → Extractor →
 *     [Inferencer] → Evaluator → Router).
 *   - GitHub / npm / Anthropic-skill / MCP-server URL → direct path
 *     (Evaluator → Router only), no fetching/parsing/inference.
 */

import { assertRequiredSecrets, config } from "./config.js";
import { urlKind } from "./url-kind.js";
import { fetchMedia } from "./fetchers/index.js";
import { isSparseCaption, captionMentionsLink, combinedText } from "./parser/caption.js";
import { ocrImages } from "./parser/ocr.js";
import { extractExplicit } from "./extract/explicit.js";
import { inferCandidates } from "./infer/search.js";
import { scoreAll } from "./infer/score.js";
import { evaluateAll } from "./evaluate/index.js";
import { routeAll } from "./route/rules.js";
import { auditAll } from "./audit/index.js";
import { writeReport } from "./report/template.js";
import { runInteractive } from "./interactive/index.js";
import { createPrompt, isInteractiveTty } from "./interactive/prompt.js";

const DIRECT_KINDS = new Set(["github", "npm", "anthropic-skill", "mcp-server"]);
const MEDIA_KINDS = new Set(["instagram", "youtube", "facebook"]);

/**
 * Build a placeholder evaluation when running in --dry mode. No network,
 * no LLM. Lets the user exercise the report layout offline.
 */
function synthesizeDryEvaluation(candidate) {
  return {
    kind: candidate.kind,
    url: candidate.url,
    name: candidate.metadata?.repo || candidate.metadata?.pkg || candidate.url,
    summary: candidate.metadata?.description || "(dry run — no metadata fetched)",
    provenance: candidate.metadata || {},
    readmeExcerpt: "",
    installSnippet: null,
    qualityFlags: ["dry-run"],
    whatItIs: `(dry) ${candidate.kind} candidate`,
    whatItDoes: "Dry-run mode: real evaluation skipped.",
    runtimeShape: "either",
    rationale: "Dry run — routing rules applied without LLM assessment.",
    confidence: candidate.confidence ?? 1.0,
  };
}

/**
 * @param {string} url
 * @param {{
 *   sync?: boolean,
 *   noOcr?: boolean,
 *   forceInfer?: boolean,
 *   pasteCaption?: string,
 *   dry?: boolean,
 *   fixture?: object,
 *   interactive?: boolean,    // v0.2 — opens the Q&A → plan → approve → execute flow
 *   audit?: boolean,          // default true; pass false to skip the deep audit
 *   prompter?: object,        // injectable prompter (for tests)
 * }} opts
 */
export async function discoverFromUrl(url, opts = {}) {
  const kind = urlKind(url);

  let pipeline;
  if (DIRECT_KINDS.has(kind.kind)) {
    pipeline = await runDirectPipeline(url, kind.kind, opts);
  } else if (MEDIA_KINDS.has(kind.kind)) {
    pipeline = await runMediaPipeline(url, kind.kind, opts);
  } else {
    throw new Error(
      `Unsupported URL kind: ${kind.kind}. ` +
        `Supported: instagram, youtube, facebook posts; github, npm, ` +
        `anthropic-skill, mcp-server URLs.`
    );
  }

  if (opts.interactive) {
    return openInteractiveFlow(url, pipeline, opts);
  }

  return writeReportOnly(url, pipeline);
}

async function writeReportOnly(url, pipeline) {
  const written = await writeReport({
    url,
    mode: pipeline.mode,
    caption: pipeline.caption,
    author: pipeline.author,
    evaluations: pipeline.evaluations,
    nearMisses: pipeline.nearMisses,
    inferQuery: pipeline.inferQuery,
    fetchSource: pipeline.fetchSource,
  });
  return {
    ...written,
    mode: pipeline.mode,
    evaluations: pipeline.evaluations,
    nearMisses: pipeline.nearMisses,
    fetcherSource: pipeline.fetchSource,
  };
}

async function openInteractiveFlow(url, pipeline, opts) {
  const ownsPrompter = !opts.prompter;
  const prompter =
    opts.prompter ||
    (isInteractiveTty()
      ? createPrompt()
      : null);

  if (!prompter) {
    process.stderr.write(
      "Interactive mode requires a TTY. Falling back to report-only.\n"
    );
    return writeReportOnly(url, pipeline);
  }

  if (pipeline.evaluations.length === 0) {
    process.stdout.write(
      "\nNo candidates to install. Writing report-only.\n"
    );
    if (ownsPrompter) prompter.close();
    return writeReportOnly(url, pipeline);
  }

  try {
    const result = await runInteractive({
      inputUrl: url,
      mode: pipeline.mode,
      evaluations: pipeline.evaluations,
      prompter,
    });
    return {
      ...result,
      path: result.reportPath || null,
      evaluations: pipeline.evaluations,
      nearMisses: pipeline.nearMisses,
      fetcherSource: pipeline.fetchSource,
    };
  } finally {
    if (ownsPrompter) prompter.close();
  }
}

async function runDirectPipeline(url, kind, opts) {
  if (!opts.dry) assertRequiredSecrets({ needFirecrawl: false });

  const candidate = { kind, url, confidence: 1.0, rawMatch: url };
  const evals = opts.dry
    ? [synthesizeDryEvaluation(candidate)]
    : await evaluateAll([candidate]);
  const routed = routeAll(evals);

  // Deep audit: enumerate installable artifacts inside the repo (or
  // produce structured rationale for non-GitHub kinds). Auto-on; the
  // CLI's `--no-audit` flag flips opts.audit to false. Failures inside
  // the audit degrade to a deterministic finding — never throw.
  //
  // Dry mode still runs the audit: the orchestrator clones + walks +
  // classifies, then short-circuits the LLM call so findings are
  // deterministic only. This lets the user exercise the multi-finding
  // output offline. Network failures during clone fall through to the
  // existing whole-repo deterministic fallback.
  const audited = await auditAll(routed, {
    audit: opts.audit !== false,
    dry: !!opts.dry,
  });

  return {
    mode: "direct",
    evaluations: audited,
    nearMisses: [],
    inferQuery: null,
    caption: null,
    author: null,
    fetchSource: null,
  };
}

/**
 * Generalized media pipeline. Handles Instagram, YouTube, and Facebook
 * URLs through a kind-aware fetcher, then runs the same Parser → Extractor
 * → Inferencer → Evaluator → Router → Audit chain.
 *
 * Audit convergence: when the extractor finds an explicit GitHub repo
 * reference (or the inferencer surfaces a high-confidence one) inside
 * the caption / title / description / transcript, that candidate goes
 * through the same auditAll() that runs for direct GitHub URLs. Per
 * user choice, only confidence ≥ config.audit.askThreshold triggers a
 * clone — low-confidence inferred matches still get a deterministic
 * finding labeled "audit skipped, low confidence".
 */
async function runMediaPipeline(url, kind, opts) {
  const mediaNeedsFirecrawl =
    !opts.pasteCaption && (kind === "instagram" || kind === "facebook");
  if (!opts.dry) assertRequiredSecrets({ needFirecrawl: mediaNeedsFirecrawl });

  // 1) Fetch
  const post = opts.fixture
    ? opts.fixture
    : await fetchMedia(url, kind, { pasteCaption: opts.pasteCaption });

  // 2) Parse — caption + optional OCR (IG image posts only; YT/FB videos
  // don't benefit from OCR since their text channels are richer).
  let ocrTexts = [];
  if (
    kind === "instagram" &&
    !opts.noOcr &&
    isSparseCaption(post.caption) &&
    post.imageUrls?.length > 0 &&
    !opts.dry
  ) {
    ocrTexts = await ocrImages(post.imageUrls).catch(() => []);
  }
  const text = combinedText(post, ocrTexts);

  // 3) Extract explicit references
  const explicit = extractExplicit(text);

  // 4) Decide whether to infer
  const shouldInfer =
    opts.forceInfer ||
    (explicit.length === 0 && (text.length > 0 || captionMentionsLink(post.caption)));

  let inferred = [];
  let inferQuery = null;
  let nearMisses = [];

  if (shouldInfer && !opts.dry) {
    const result = await inferCandidates(text);
    inferQuery = result.query;
    inferred = scoreAll(result.candidates, text);
    const above = inferred.filter((c) => c.confidence >= config.confidenceThreshold);
    const below = inferred.filter((c) => c.confidence < config.confidenceThreshold);
    nearMisses = below.slice(0, 3);
    inferred = above.slice(0, config.maxCandidates);
  }

  // 5) Evaluate (explicit always pass-through with confidence 1.0)
  const allCandidates = [...explicit, ...inferred].slice(0, config.maxCandidates);
  const evaluations = opts.dry
    ? allCandidates.map((c) => synthesizeDryEvaluation(c))
    : await evaluateAll(allCandidates);

  // 6) Route
  const routed = routeAll(evaluations);

  // 7) Audit — converge media-derived candidates into the same deep audit
  // that direct-pipeline URLs run. Confidence-gated per user choice; the
  // gate lives inside auditAll so the deterministic skip-finding has access
  // to the candidate's evaluation context.
  const audited = await auditAll(routed, {
    audit: opts.audit !== false,
    dry: !!opts.dry,
    minAuditConfidence: config.audit.askThreshold,
  });

  const mode =
    explicit.length > 0 && inferred.length > 0
      ? "mixed"
      : inferred.length > 0
        ? "inferred"
        : "explicit";

  return {
    mode,
    evaluations: audited,
    nearMisses,
    inferQuery,
    caption: post.caption,
    author: post.author,
    fetchSource: post.source,
    sourceKind: kind,
  };
}

// Back-compat alias for any external caller / older tests.
async function runInstagramPipeline(url, opts) {
  return runMediaPipeline(url, "instagram", opts);
}
// Suppress unused-symbol lint without exporting publicly.
void runInstagramPipeline;
