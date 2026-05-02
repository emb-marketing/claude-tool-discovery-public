/**
 * Stage an internal remote install request.
 *
 * Public local-first users do not need this executor. It remains as a
 * generic escape hatch for private environments that configure
 * TOOL_DISCOVERY_SYNC_SCRIPT.
 *
 * Wire-format schema (bump `schemaVersion` for breaking changes):
 *
 *   {
 *     "schemaVersion":  "1",
 *     "createdAt":      "2026-04-30T12:34:56Z",
 *     "originator":     "claude-tool-discovery@<host>",
 *     "kind":           "install-vps-skill" | "install-vps-mcp" | ...,
 *     "candidate": {
 *        "url": "...",
 *        "name": "...",
 *        "summary": "...",
 *        "kind": "github" | ...,
 *        "evaluation": { ... }
 *     },
 *     "actions": [
 *        // a flat list of concrete steps for the remote consumer
 *        { "type": "git-clone",  "url": "...", "target": "~/.claude/skills/<name>/" },
 *        { "type": "shell",      "cmd": "...", "args": [...], "cwd": "..." },
 *        { "type": "mcp-add",    "scope": "global", "name": "...", "entry": {...} }
 *     ],
 *     "humanSummary": "Install <name> as a global Claude skill remotely."
 *   }
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, writeFile } from "node:fs/promises";
import { hostname } from "node:os";
import { join } from "node:path";

import { config } from "../config.js";
import { pathExists } from "./safety.js";

const execFileAsync = promisify(execFile);

const SCHEMA_VERSION = "1";

function nowIso() {
  return new Date().toISOString().replace(/\.\d+Z$/, "Z");
}

function slugify(s) {
  return (s || "request")
    .toString()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60) || "request";
}

/**
 * Build the wire-format payload from a step + its decisions.
 * The caller has already collected the user's answers; this just
 * assembles them into the remote queue schema.
 *
 * @param {object} step
 * @returns {object}
 */
export function buildVpsPayload(step) {
  const c = step.candidate || {};
  const decisions = step.decisions || {};

  // Default: install as a global Claude skill on the remote consumer.
  // If the candidate is an MCP server, queue an mcp-add action instead.
  const actions = [];

  if (c.kind === "github" || c.kind === "anthropic-skill") {
    const skillName = decisions["skill-name"] || slugify(c.name || c.url);
    actions.push({
      type: "git-clone",
      url: c.url,
      target: `~/.claude/skills/${skillName}/`,
      depth: 1,
    });
  } else if (c.kind === "mcp-server" || decisions["mcp-target"]) {
    actions.push({
      type: "mcp-add",
      scope: decisions["mcp-target"]?.includes("global") ? "global" : "project",
      name: decisions["skill-name"] || slugify(c.name || c.url),
      entry: step.payload?.mcpEntry || {
        command: "node",
        args: [c.url],
      },
    });
  } else if (c.kind === "npm") {
    actions.push({
      type: "shell",
      cmd: "npm",
      args: ["install", c.name || c.metadata?.pkg || ""],
      cwd: decisions["target-project"] || "~/projects",
    });
  } else {
    actions.push({
      type: "manual-review",
      url: c.url,
      reason: `Unknown candidate kind for remote queue: ${c.kind}`,
    });
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    createdAt: nowIso(),
    originator: `claude-tool-discovery@${hostname()}`,
    kind: c.kind === "mcp-server" ? "install-vps-mcp" : "install-vps-skill",
    candidate: {
      url: c.url,
      name: c.name || c.whatItIs || c.url,
      summary: c.whatItDoes || c.summary || "",
      kind: c.kind,
      evaluation: {
        runtimeShape: c.runtimeShape,
        rationale: c.rationale,
        provenance: c.provenance,
        qualityFlags: c.qualityFlags || [],
      },
    },
    actions,
    humanSummary:
      step.preview ||
      `Queue remote install for ${c.name || c.url}.`,
  };
}

export function previewVpsQueue(step) {
  const payload = buildVpsPayload(step);
  return `Queue -> remote install queue (${payload.actions.length} action${
    payload.actions.length === 1 ? "" : "s"
  })`;
}

/**
 * Write the payload to a staging dir and pipe it through the configured
 * private sync script.
 */
export async function executeVpsQueue(step, { prompter, dryRun = false } = {}) {
  void prompter; // queueing has no risky local side effects, no prompt needed
  const payload = buildVpsPayload(step);

  const stagingDir = join(config.cacheDir, "vps-queue");
  await mkdir(stagingDir, { recursive: true });

  const slug = slugify(payload.candidate?.name || payload.candidate?.url);
  const stagedPath = join(
    stagingDir,
    `${nowIso().replace(/[:.]/g, "-")}-${slug}.json`
  );
  await writeFile(stagedPath, JSON.stringify(payload, null, 2) + "\n", "utf8");

  if (dryRun) {
    return { ok: true, target: stagedPath, dryRun: true };
  }

  if (!config.vpsSyncScript || !(await pathExists(config.vpsSyncScript))) {
    return {
      ok: false,
      target: stagedPath,
      reason: "TOOL_DISCOVERY_SYNC_SCRIPT is not configured or not found; payload staged locally only.",
    };
  }

  try {
    const { stdout, stderr } = await execFileAsync(
      config.vpsSyncScript,
      ["report", stagedPath, "--kind", "install-queue"],
      { timeout: 30_000 }
    );
    return {
      ok: true,
      target: stagedPath,
      stdout: stdout.slice(-400),
      stderr: stderr.slice(-400),
    };
  } catch (err) {
    return {
      ok: false,
      target: stagedPath,
      reason: `sync script failed: ${err.message}`,
    };
  }
}
