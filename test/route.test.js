/**
 * Routing rules — pure logic, no network.
 */

import { test } from "node:test";
import assert from "node:assert/strict";

import { routeOne } from "../src/route/rules.js";
import { config } from "../src/config.js";

function ev(overrides = {}) {
  return {
    kind: "github",
    url: "https://github.com/foo/bar",
    name: "bar",
    summary: "x",
    qualityFlags: [],
    runtimeShape: "either",
    rationale: "test",
    confidence: 1.0,
    ...overrides,
  };
}

test("low-confidence inferred → skip", () => {
  const r = routeOne(ev({ confidence: 0.2 }));
  assert.equal(r.route, "skip");
  assert.match(r.routeReason, /threshold/i);
});

test("at-threshold confidence does NOT trigger low-confidence skip", () => {
  const r = routeOne(ev({ confidence: config.confidenceThreshold }));
  assert.notEqual(r.routeRule, "low-confidence-inferred");
});

test("local-cli runtime → local route", () => {
  const r = routeOne(ev({ runtimeShape: "local-cli" }));
  assert.equal(r.route, "local");
});

test("background-agent → skip for local-first public CLI", () => {
  const r = routeOne(ev({ runtimeShape: "background-agent" }));
  assert.equal(r.route, "skip");
});

test("either → local", () => {
  const r = routeOne(ev({ runtimeShape: "either" }));
  assert.equal(r.route, "local");
});

test("evaluator says skip → skip", () => {
  const r = routeOne(ev({ runtimeShape: "skip", rationale: "broken" }));
  assert.equal(r.route, "skip");
});

test("no-license flag → skip", () => {
  const r = routeOne(ev({ qualityFlags: ["no-license"] }));
  assert.equal(r.route, "skip");
  assert.match(r.routeReason, /no-license/);
});

test("archived flag → skip", () => {
  const r = routeOne(ev({ qualityFlags: ["archived"] }));
  assert.equal(r.route, "skip");
});

test("doc-link kind → skip", () => {
  const r = routeOne(ev({ kind: "doc-link", runtimeShape: "either" }));
  assert.equal(r.route, "skip");
});
