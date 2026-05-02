/**
 * Add an MCP server entry to ~/.mcp.json (global) or
 * <project>/.mcp.json (project-local).
 *
 * Strategy: read the existing JSON, deep-merge in the new entry under
 * `mcpServers.<name>`, write atomically (temp file + rename), backing up
 * the previous content first.
 *
 * Refuses to overwrite an existing entry without explicit confirmation
 * (prompter.yesNo). If the existing entry is byte-identical, it's a
 * no-op and reports `noop: true`.
 *
 * step.payload shape:
 *   {
 *     scope:     "global" | "project",
 *     name:      string,         // key under mcpServers
 *     entry:     object,         // the MCP config, e.g. { command, args, env }
 *     projectDir?: string        // required when scope === "project"
 *   }
 */

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { homedir } from "node:os";

import {
  assertNoSecretsInPath,
  assertWithinHome,
  backupFile,
  pathExists,
} from "./safety.js";

function targetPath(payload) {
  if (payload.scope === "global") return join(homedir(), ".mcp.json");
  if (payload.scope === "project" && payload.projectDir) {
    return join(payload.projectDir, ".mcp.json");
  }
  throw new Error(`Invalid MCP payload: ${JSON.stringify(payload)}`);
}

export function previewLocalMcp(payload) {
  return `Add MCP "${payload.name}" → ${targetPath(payload)}`;
}

async function readJsonSafe(path) {
  try {
    const raw = await readFile(path, "utf8");
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === "ENOENT") return null;
    throw new Error(`Existing ${path} is not valid JSON: ${err.message}`);
  }
}

async function atomicWriteJson(path, obj) {
  const tmp = `${path}.tmp.${Date.now()}`;
  await mkdir(dirname(path), { recursive: true });
  await writeFile(tmp, JSON.stringify(obj, null, 2) + "\n", "utf8");
  await rename(tmp, path);
}

export async function executeLocalMcp(step, { prompter }) {
  const path = targetPath(step.payload);
  assertNoSecretsInPath(path);
  assertWithinHome(path);

  const existing = (await readJsonSafe(path)) || { mcpServers: {} };
  if (!existing.mcpServers || typeof existing.mcpServers !== "object") {
    existing.mcpServers = {};
  }

  const { name, entry } = step.payload;

  if (existing.mcpServers[name]) {
    const current = JSON.stringify(existing.mcpServers[name]);
    const next = JSON.stringify(entry);
    if (current === next) {
      return { ok: true, noop: true, target: path };
    }
    if (!prompter) {
      throw new Error(
        `MCP "${name}" already exists in ${path} with different config (non-interactive abort)`
      );
    }
    const overwrite = await prompter.yesNo(
      `MCP "${name}" already exists in ${path}. Overwrite?`,
      false
    );
    if (!overwrite) return { ok: false, reason: "user-declined-overwrite", target: path };
  }

  if (await pathExists(path)) {
    const backup = await backupFile(path).catch(() => null);
    if (backup) console.log(`  ↳ ${path} backed up to ${backup}`);
  }

  existing.mcpServers[name] = entry;
  await atomicWriteJson(path, existing);
  return { ok: true, target: path };
}
