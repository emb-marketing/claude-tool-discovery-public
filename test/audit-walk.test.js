/**
 * Walker tests — pure I/O on a temp fixture tree. No clone, no network.
 *
 * Verifies that classifyArtifacts produces one finding per recognized
 * installable artifact, and that listFiles skips noise directories.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { listFiles, classifyArtifacts, readRepoSignals } from "../src/audit/walk.js";

async function makeTree(spec) {
  const root = await mkdtemp(join(tmpdir(), "ctd-walk-test-"));
  for (const [path, content] of Object.entries(spec)) {
    const full = join(root, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content, "utf8");
  }
  return root;
}

test("listFiles skips node_modules and .git", async () => {
  const root = await makeTree({
    "README.md": "# x",
    "src/index.js": "// x",
    "node_modules/x/package.json": "{}",
    ".git/HEAD": "ref",
  });
  try {
    const files = await listFiles(root);
    assert.ok(files.includes("README.md"));
    assert.ok(files.includes("src/index.js"));
    assert.ok(!files.some((f) => f.startsWith("node_modules")));
    assert.ok(!files.some((f) => f.startsWith(".git")));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyArtifacts: SKILL.md → skill finding with frontmatter", async () => {
  const root = await makeTree({
    "skills/parse-receipts/SKILL.md":
      "---\nname: parse-receipts\ndescription: Parse line items.\n---\n# Body",
  });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    assert.equal(arts.length, 1);
    assert.equal(arts[0].artifactKind, "skill");
    assert.equal(arts[0].name, "parse-receipts");
    assert.equal(arts[0].pathInRepo, "skills/parse-receipts");
    assert.equal(arts[0].context.frontmatter?.description, "Parse line items.");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyArtifacts: mcp.json → mcp-server finding", async () => {
  const root = await makeTree({
    "mcp.json": '{"command": "node", "args": ["server.js"]}',
  });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    assert.equal(arts.length, 1);
    assert.equal(arts[0].artifactKind, "mcp-server");
    assert.equal(arts[0].context.mcpJson.command, "node");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyArtifacts: package.json with @modelcontextprotocol → mcp-server", async () => {
  const root = await makeTree({
    "package.json": JSON.stringify({
      name: "my-mcp",
      dependencies: { "@modelcontextprotocol/sdk": "^1.0.0" },
    }),
  });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    assert.equal(arts.length, 1);
    assert.equal(arts[0].artifactKind, "mcp-server");
    assert.equal(arts[0].name, "my-mcp");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyArtifacts: package.json with bin → cli-tool", async () => {
  const root = await makeTree({
    "package.json": JSON.stringify({ name: "my-tool", bin: { "my-tool": "./bin.js" } }),
  });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    assert.equal(arts.length, 1);
    assert.equal(arts[0].artifactKind, "cli-tool");
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyArtifacts: bundles emit one finding per artifact", async () => {
  const root = await makeTree({
    "skills/a/SKILL.md": "---\nname: a\n---\n",
    "skills/b/SKILL.md": "---\nname: b\n---\n",
    "commands/foo.md": "---\nname: foo\n---\n",
    "agents/bar.md": "---\nname: bar\n---\n",
    "hooks/pre.sh": "#!/bin/sh\n",
  });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    const kinds = arts.map((a) => a.artifactKind).sort();
    assert.deepEqual(
      kinds,
      ["agent", "hook", "skill", "skill", "slash-command"]
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyArtifacts: empty tree returns []", async () => {
  const root = await makeTree({ "README.md": "just text" });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    assert.equal(arts.length, 0);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("readRepoSignals detects LICENSE and README", async () => {
  const root = await makeTree({
    "README.md": "# Hello",
    "LICENSE": "MIT",
  });
  try {
    const files = await listFiles(root);
    const sig = await readRepoSignals(root, files);
    assert.equal(sig.hasLicense, true);
    assert.match(sig.readme, /Hello/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
