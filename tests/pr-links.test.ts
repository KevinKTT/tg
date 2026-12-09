import assert from "node:assert/strict";
import test from "node:test";
import type { MovementRow } from "../lib/db";
import { implementCategory, loadPrLinks } from "../lib/pr-links";

function movement(slug: string, name: string, scoreKind = "load"): MovementRow {
  return { slug, name, category: "lift", scoreKind, sort: 0, custom: false };
}

const catalog = [
  movement("clean_and_jerk", "Clean & jerk"),
  movement("squat_clean", "Squat clean"),
  movement("deadlift", "Deadlift"),
  movement("fran", "Fran", "time"),
];

test("deep links a known loaded movement", () => {
  const result = loadPrLinks([{ slug: "clean_and_jerk", name: "Clean & jerk" }], catalog);
  assert.equal(result.hasLoaded, true);
  assert.deepEqual(result.links, [{ href: "/prs#clean_and_jerk", name: "Clean & jerk" }]);
});

test("normalizes text-scanned aliases", () => {
  const result = loadPrLinks([{ slug: "clean", name: "clean" }], catalog);
  assert.deepEqual(result.links, [{ href: "/prs#squat_clean", name: "Squat clean" }]);
});

test("falls back to the PR page when the loaded movement is not in the catalog", () => {
  const result = loadPrLinks([{ slug: "db-clean-and-jerk", name: "Dumbbell Clean and Jerk" }], catalog);
  assert.equal(result.hasLoaded, true);
  assert.deepEqual(result.links, []);
});

test("ignores bodyweight-only workouts", () => {
  const result = loadPrLinks([{ slug: "air-squat", name: "Air Squat" }], catalog);
  assert.equal(result.hasLoaded, false);
  assert.deepEqual(result.links, []);
});

test("returns one link per loaded movement and dedupes repeats", () => {
  const result = loadPrLinks(
    [
      { slug: "clean_and_jerk", name: "Clean & jerk" },
      { slug: "deadlift", name: "Deadlift" },
      { slug: "clean_and_jerk", name: "Clean & jerk" },
    ],
    catalog,
  );
  assert.deepEqual(result.links, [
    { href: "/prs#clean_and_jerk", name: "Clean & jerk" },
    { href: "/prs#deadlift", name: "Deadlift" },
  ]);
});

test("only treats external implement movements as loaded", () => {
  assert.equal(implementCategory("clean_and_jerk"), "barbell");
  assert.equal(implementCategory("db-clean-and-jerk"), "dumbbell");
  assert.equal(implementCategory("air-squat"), null);
  assert.equal(loadPrLinks([{ slug: "wall_ball", name: "Wall ball" }], catalog).hasLoaded, false);
});
