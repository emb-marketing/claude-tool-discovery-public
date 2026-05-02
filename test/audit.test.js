/**
 * Audit-stage unit tests.
 *
 * Covers the new v0.3 surface:
 *   - classifyDirectories() emits one descriptor per top-level dir,
 *     skipping noise dirs (node_modules, dist, .git).
 *   - buildDirectoryFinding() applies name-based heuristics —
 *     tests/.github → skip, examples/cookbooks → ambiguous.
 *   - normalizeFinding() accepts the new "directory" artifactKind.
 *   - rationaleForArtifact() short-circuits in dry mode.
 *
 * No network, no LLM, no clone — uses node:fs.mkdtemp to build a fake
 * repo tree on disk for the walker.
 */

import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  classifyDirectories,
  classifyArtifacts,
  listFiles,
  WALK_VERSION,
} from "../src/audit/walk.js";
import {
  buildDirectoryFinding,
  normalizeFinding,
  defaultActionFor,
} from "../src/audit/finding.js";
import { rationaleForArtifact } from "../src/audit/rationale-llm.js";

async function makeFakeRepo(layout) {
  const root = await mkdtemp(join(tmpdir(), "ctd-test-"));
  for (const [path, content] of Object.entries(layout)) {
    const full = join(root, path);
    if (path.endsWith("/")) {
      await mkdir(full, { recursive: true });
    } else {
      await mkdir(join(full, ".."), { recursive: true });
      await writeFile(full, content ?? "", "utf8");
    }
  }
  return root;
}

test("WALK_VERSION exists and is a number", () => {
  assert.equal(typeof WALK_VERSION, "number");
});

test("classifyDirectories: emits descriptors for top-level dirs, skipping noise", async () => {
  const root = await makeFakeRepo({
    "examples/foo.md": "# example",
    "cookbooks/recipe.ipynb": "{}",
    "tests/test_a.py": "assert True",
    "node_modules/pkg/index.js": "x",
    "dist/bundle.js": "x",
    ".git/HEAD": "ref",
    "README.md": "# repo",
  });

  try {
    const dirs = await classifyDirectories(root, { fileCount: 7 });
    const names = dirs.map((d) => d.name).sort();
    assert.deepEqual(names, ["cookbooks", "examples", "tests"]);
    for (const d of dirs) {
      assert.equal(d.artifactKind, "directory");
      assert.equal(d.pathInRepo, d.name);
      assert.ok(d.context.defaultRecommendation);
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("classifyDirectories: respects maxDirs cap", async () => {
  const layout = {};
  for (let i = 0; i < 20; i++) layout[`dir${i}/.keep`] = "";
  const root = await makeFakeRepo(layout);
  try {
    const dirs = await classifyDirectories(root, {}, { maxDirs: 5 });
    assert.equal(dirs.length, 5);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("buildDirectoryFinding: tests/ → skip with high confidence", () => {
  const candidate = { url: "https://github.com/x/y", route: "local", qualityFlags: [] };
  const descriptor = {
    artifactKind: "directory",
    name: "tests",
    pathInRepo: "tests",
    context: {
      defaultRecommendation: "skip",
      defaultConfidence: 0.9,
      defaultNote: "Test suite — not for end-user install.",
      childCount: 4,
      childPreview: ["test_a.py", "test_b.py"],
    },
  };
  const f = buildDirectoryFinding(candidate, descriptor);
  assert.equal(f.recommendation, "skip");
  assert.ok(f.confidence >= 0.85);
  assert.equal(f.suggestedAction.action, "skip");
  assert.match(f.rationale.summary, /tests\//);
});

test("buildDirectoryFinding: cookbooks/ → ambiguous, triggers Q&A territory", () => {
  const candidate = { url: "https://github.com/x/y", route: "local", qualityFlags: [] };
  const descriptor = {
    artifactKind: "directory",
    name: "cookbooks",
    pathInRepo: "cookbooks",
    context: {
      defaultRecommendation: "ambiguous",
      defaultConfidence: 0.6,
      defaultNote: "Recipe-style notebooks — cherry-pick.",
      childCount: 12,
      childPreview: ["foo.ipynb", "bar.ipynb"],
    },
  };
  const f = buildDirectoryFinding(candidate, descriptor);
  assert.equal(f.recommendation, "ambiguous");
  assert.ok(f.confidence < 0.8); // below askThreshold default
  assert.equal(f.suggestedAction.action, "skip");
});

test("buildDirectoryFinding: route=skip beats per-dir hint", () => {
  const candidate = { url: "https://github.com/x/y", route: "skip", qualityFlags: ["archived"] };
  const descriptor = {
    artifactKind: "directory",
    name: "src",
    pathInRepo: "src",
    context: {
      defaultRecommendation: "ambiguous",
      defaultConfidence: 0.55,
      defaultNote: "Library source.",
      childCount: 50,
      childPreview: ["index.js"],
    },
  };
  const f = buildDirectoryFinding(candidate, descriptor);
  assert.equal(f.recommendation, "skip");
  assert.ok(f.rationale.cons.some((c) => /archived/i.test(c)));
});

test("normalizeFinding: accepts directory artifactKind", () => {
  const raw = {
    id: "dir-examples",
    artifactKind: "directory",
    name: "examples",
    pathInRepo: "examples",
    recommendation: "ambiguous",
    confidence: 0.6,
    rationale: { summary: "examples/ dir", pros: [], cons: [], notes: [] },
    suggestedAction: { action: "skip", payload: {} },
  };
  const out = normalizeFinding(raw);
  assert.equal(out.artifactKind, "directory");
  assert.equal(out.recommendation, "ambiguous");
});

test("defaultActionFor: directory → skip by default", () => {
  const action = defaultActionFor(
    { artifactKind: "directory", name: "examples", pathInRepo: "examples" },
    { route: "local", url: "https://github.com/x/y" }
  );
  assert.equal(action.action, "skip");
});

test("rationaleForArtifact: dry mode returns null without making LLM call", async () => {
  // No need to mock — opts.dry short-circuits before client init.
  const result = await rationaleForArtifact(
    {
      artifactKind: "directory",
      name: "examples",
      pathInRepo: "examples",
      context: { defaultNote: "x", childPreview: [] },
      candidate: { url: "https://github.com/x/y", qualityFlags: [] },
    },
    { dry: true }
  );
  assert.equal(result, null);
});

test("classifyArtifacts: still detects skills (no regression)", async () => {
  const root = await makeFakeRepo({
    "skills/foo/SKILL.md": "---\nname: foo\n---\nbody",
    "skills/bar/SKILL.md": "---\nname: bar\n---\nbody",
  });
  try {
    const files = await listFiles(root);
    const arts = await classifyArtifacts(root, files);
    const skillNames = arts
      .filter((a) => a.artifactKind === "skill")
      .map((a) => a.name)
      .sort();
    assert.deepEqual(skillNames, ["bar", "foo"]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
