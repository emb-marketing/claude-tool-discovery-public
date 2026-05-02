# PROJECT_MAP — claude-tool-discovery

_Last updated: 2026-05-02 (v0.4 public local-first handoff)_

## What this project is

`claude-tool-discovery` is a Node 20+ CLI/library that takes an Instagram, YouTube, or Facebook post URL, or a direct GitHub/npm/Anthropic-skill/MCP URL, and produces a local Claude/Codex install recommendation. It can write a redacted Markdown report or run an interactive flow that asks a few questions, shows an implementation plan, and executes approved local actions.

## Annotated tree

```text
claude-tool-discovery/
├── README.md                  # Public setup, usage, troubleshooting
├── PROJECT_MAP.md             # This navigation map
├── package.json               # ESM, Node 20+, CLI bin and scripts
├── package-lock.json          # Locked npm dependency graph
├── .env.example               # Safe public env template
├── .gitignore                 # Runtime/private workspace excludes
├── .npmignore                 # Defensive package tarball excludes
├── LICENSE                    # MIT license
│
├── bin/
│   └── discover.js            # CLI entrypoint and argv parsing
│
├── src/
│   ├── index.js               # discoverFromUrl(url, opts), single public entrypoint
│   ├── config.js              # Env loading, paths, thresholds, model names
│   ├── url-kind.js            # URL classification for media/direct inputs
│   │
│   ├── fetchers/              # Kind-specific media fetcher chains
│   │   ├── index.js           # FETCHER_CHAINS dispatcher
│   │   ├── firecrawl.js       # Instagram Firecrawl fetcher
│   │   ├── oembed.js          # Instagram oEmbed fallback
│   │   ├── graph-api.js       # Instagram Graph API fallback
│   │   ├── html-fallback.js   # Instagram HTML fallback
│   │   ├── facebook/          # Facebook Firecrawl, oEmbed, HTML, Graph fetchers
│   │   └── youtube/           # Transcript, oEmbed, yt-dlp, Data API fetchers
│   │
│   ├── parser/
│   │   ├── caption.js         # Text normalization and combined media text
│   │   └── ocr.js             # Optional Claude vision OCR for Instagram images
│   │
│   ├── extract/
│   │   └── explicit.js        # Regex extraction for GitHub/npm/skill/MCP refs
│   │
│   ├── infer/
│   │   ├── search.js          # LLM-assisted search for implied tools
│   │   └── score.js           # Confidence scoring for inferred candidates
│   │
│   ├── evaluate/
│   │   ├── index.js           # Candidate evaluator dispatcher
│   │   ├── github.js          # GitHub metadata and README signals
│   │   ├── npm.js             # npm metadata and package signals
│   │   ├── anthropic-skill.js # Anthropic skill page evaluation
│   │   ├── mcp.js             # MCP-specific evaluation
│   │   └── claude.js          # LLM-backed quality/runtime assessment
│   │
│   ├── route/
│   │   └── rules.js           # Declarative routing heuristics
│   │
│   ├── audit/
│   │   ├── index.js           # Audit dispatcher
│   │   ├── github.js          # Clone/walk/audit orchestration for GitHub repos
│   │   ├── clone.js           # Shallow clone with size/time limits
│   │   ├── walk.js            # Artifact and directory classifiers
│   │   ├── finding.js         # Normalized audit finding/action mapping
│   │   ├── rationale-llm.js   # Per-artifact rationale generation
│   │   └── direct-llm.js      # Metadata rationale for non-GitHub direct URLs
│   │
│   ├── interactive/
│   │   ├── index.js           # Q&A, plan assembly, approval, execution
│   │   ├── prompt.js          # Readline wrapper and scripted test prompter
│   │   ├── questions.js       # Adaptive questions with fallback templates
│   │   ├── plan.js            # ImplementationPlan structure and renderer
│   │   └── approve.js         # Approve / revise / cancel gate
│   │
│   ├── implement/
│   │   ├── index.js           # Executor dispatcher and plan execution
│   │   ├── safety.js          # Path/secret checks, backups, confirmations
│   │   ├── local-skill.js     # Clone a skill into global or project-local .claude/skills
│   │   ├── local-mcp.js       # Add MCP entries to global or project-local .mcp.json
│   │   ├── local-npm.js       # npm install with project-directory guardrails
│   │   ├── local-gh.js        # Clone a generic GitHub repo locally
│   │   └── vps-queue.js       # Internal remote-queue executor; not required for public local use
│   │
│   ├── report/
│   │   ├── template.js        # Markdown report rendering and disk write
│   │   └── redact.js          # Secret/path redaction before report writes
│   │
│   └── cache/
│       └── disk.js            # SHA-256 keyed disk cache
│
└── test/
    ├── fixtures/              # Offline fixtures used by --dry
    └── *.test.js              # Node test runner coverage for pipeline pieces
```

## Entry points and data flow

1. `bin/discover.js` parses CLI flags, chooses interactive vs report-only mode, and calls the library.
2. `src/index.js` exports `discoverFromUrl(url, opts)`, detects the URL kind, and dispatches to either the media pipeline or direct pipeline.
3. Media URLs run fetcher → parser → extractor → optional inferencer → evaluator → router → audit.
4. Direct URLs run evaluator → router → audit.
5. Report-only mode writes a redacted Markdown report. Interactive mode asks scoped questions, renders a plan, asks for approval, executes approved local steps, and writes an annotated report.

## Where to find things

| Task | Start here |
|---|---|
| Add a media fetcher | `src/fetchers/` and register in `src/fetchers/index.js` |
| Add a new direct URL kind | `src/url-kind.js`, `src/evaluate/`, and `src/evaluate/index.js` |
| Tune routing | `src/route/rules.js` |
| Tune deep audit classification | `src/audit/walk.js` and `src/audit/finding.js` |
| Change interactive questions | `src/interactive/questions.js` |
| Change local install behavior | `src/implement/` |
| Change report output | `src/report/template.js` |
| Change redaction | `src/report/redact.js` |
| Update env defaults | `src/config.js` and `.env.example` |
| Run offline smoke test | `npm run discover -- --dry --fixture explicit-github` |

## Conventions

- ESM only (`"type": "module"`), Node 20+.
- `discoverFromUrl(url, opts)` is the public library entrypoint.
- Each pipeline stage exposes its public interface through that stage directory’s `index.js` where practical.
- Real reports must pass through `src/report/redact.js` before disk write.
- Local executors must keep path and secret-safety checks in `src/implement/safety.js`.
- Shell-outs use argument arrays, not string-interpolated shell commands.
- Dry mode should remain useful without API keys or network calls.
