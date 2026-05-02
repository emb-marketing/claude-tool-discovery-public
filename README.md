# claude-tool-discovery

Local-first discovery for Claude/Codex users.

`claude-tool-discovery` takes a social post URL or a direct project URL and turns it into a practical recommendation: install locally, add an MCP entry, install an npm package, or skip it. It is built for the workflow where someone mentions a useful Claude/Codex skill, MCP server, or developer tool and you want to quickly inspect whether it belongs in your local setup.

## Supported Inputs

- Instagram post or reel URLs
- YouTube video, short, or `youtu.be` URLs
- Facebook public post, video, reel, watch, or share URLs
- GitHub repository URLs
- npm package URLs
- Anthropic skill page URLs
- MCP server URLs or `mcp://...` references

Media URLs run through fetchers, text extraction, optional inference, evaluation, routing, audit, and report generation. Direct GitHub/npm/skill/MCP URLs skip the media fetchers and go straight into evaluation, routing, and audit.

## Stack

- Node.js 20+ ESM CLI/library
- Anthropic SDK for evaluation, inference, question generation, and optional OCR
- Firecrawl plus platform-specific fallbacks for Instagram/Facebook media fetching
- Node’s built-in test runner for unit and pipeline tests

## Quick Start

```bash
git clone https://github.com/emb-marketing/claude-tool-discovery.git
cd claude-tool-discovery
npm install
cp .env.example .env
```

Edit `.env` and add at least:

```bash
ANTHROPIC_API_KEY=your_anthropic_api_key_here
```

Add `FIRECRAWL_API_KEY` if you want Instagram or Facebook scraping. Direct URLs and the offline smoke test do not need it.

## First-Run Smoke Test

This exercises the CLI without network calls or API keys:

```bash
npm run discover -- --dry --fixture explicit-github
```

Expected result: a Markdown report is written under `~/.claude/reports/tool-discovery/`.

For a full local verification pass:

```bash
npm test
npm run lint
npm audit --audit-level=moderate
```

## Usage

```bash
# Interactive local workflow: evaluate → ask questions → show plan → approve → execute
npm run discover -- <url>

# Report only: evaluate and write Markdown, without prompts or installs
npm run discover -- <url> --report-only

# Batch mode always forces report-only behavior
npm run discover -- --batch urls.txt

# Bypass media scraping when you already have the post text
npm run discover -- <media-url> --paste-caption "caption, transcript, or post text"

# Skip Instagram OCR
npm run discover -- <instagram-url> --no-ocr

# Run inference even if explicit links are already present
npm run discover -- <url> --force-infer
```

If stdin is not a TTY, the CLI automatically falls back to report-only mode so scripts and CI cannot accidentally start an install flow.

## How It Works

```text
Media URL
  -> Fetcher
  -> Parser
  -> Extractor
  -> optional Inferencer
  -> Evaluator
  -> Router
  -> Audit
  -> Report or Interactive Plan

Direct GitHub/npm/skill/MCP URL
  -> Evaluator
  -> Router
  -> Audit
  -> Report or Interactive Plan
```

The public library entrypoint is:

```js
import { discoverFromUrl } from "./src/index.js";

const result = await discoverFromUrl("https://github.com/owner/repo");
```

The CLI uses the same `discoverFromUrl(url, opts)` entrypoint.

## Local Actions

Interactive mode can build a plan for these local actions:

| Candidate | Local action |
|---|---|
| Claude/Codex skill repo | Clone into `~/.claude/skills/<name>/` or a project-local `.claude/skills/<name>/` directory |
| MCP server | Add an entry to `~/.mcp.json` or a project-local `.mcp.json` |
| npm package | Run `npm install <package>` inside a selected project directory |
| Generic GitHub repo | Clone into a local project directory when the audit says it is useful |
| Unsafe or irrelevant artifact | Skip with a written rationale |

Every mutating action is shown in a plan before execution. Risky steps require confirmation.

## Environment Variables

| Variable | Required | Purpose |
|---|---:|---|
| `ANTHROPIC_API_KEY` | Yes for real runs | Evaluation, question generation, OCR, and inference |
| `FIRECRAWL_API_KEY` | Instagram/Facebook only | Public post scraping fallback |
| `GITHUB_TOKEN` | Optional | Higher GitHub API rate limits; falls back to `gh auth token` when available |
| `YOUTUBE_API_KEY` | Optional | Adds richer YouTube metadata from the Data API |
| `IG_GRAPH_ACCESS_TOKEN` | Optional | Instagram Graph API for accounts you can access |
| `FB_GRAPH_ACCESS_TOKEN` | Optional | Facebook Graph API experiments; scraping remains the default |

Tuning variables are documented in `.env.example`.

## Safety Model

- Report-only mode never installs anything.
- Interactive mode shows the full plan before execution.
- Executors refuse obvious secret paths such as `.env`, `*.pem`, `*.key`, and `credentials.json`.
- File updates use atomic writes and backups where applicable.
- Shell-outs use `execFile` or `spawn` with argument arrays, not string-interpolated shell commands.
- `npm install` is refused outside the user’s `~/projects/` tree.
- Reports pass through `src/report/redact.js` before being written.

## Troubleshooting

**Missing API key**

Copy `.env.example` to `.env` and set `ANTHROPIC_API_KEY`. Add `FIRECRAWL_API_KEY` for Instagram/Facebook URLs.

**Instagram or Facebook fetch failed**

Public social scraping is fragile. Use `--paste-caption` with the visible post text when a fetcher cannot access the post.

**No confident match**

The tool intentionally reports low-confidence near misses instead of fabricating a recommendation. Try `--force-infer`, paste more context, or use a direct GitHub/npm/MCP URL.

**Interactive mode did not open**

If stdin is piped, redirected, or running in CI, the CLI uses report-only mode by design.

## Development

```bash
npm test
npm run lint
npm audit --audit-level=moderate
npm pack --dry-run
```

## Distribution

The current public handoff is clone-first: install from GitHub, configure `.env`, and run the CLI locally. The package remains marked `"private": true`; `npm pack --dry-run` is used only as a packaging sanity check.

`PROJECT_MAP.md` is the quickest way to understand where each pipeline stage lives.
