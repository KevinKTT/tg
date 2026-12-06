import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  addAthlete,
  copyDay,
  getDay,
  getScores,
  markRest,
  moveDay,
  saveGeneratedDay,
  upsertScore,
} from "../lib/db";

process.env.DATABASE_PATH = path.join(mkdtempSync(path.join(tmpdir(), "tg-transfer-")), "tg.sqlite");

const member = addAthlete({ name: "Katie", initials: "KT", sex: "f" });

function seedDay(date: string, title: string) {
  saveGeneratedDay({
    date,
    title,
    stimulus: "Short and sharp.",
    source: "manual",
    sourceText: "",
    focus: "mixed",
    format: "for_time",
    snapshot: "[]",
    track: {
      summary: "Test summary",
      warmup: "- 5 min Bike",
      warmupDurationMin: 5,
      prep: "- 5 inch worm",
      prepDurationMin: 4,
      cooldown: "- 3 min walk",
      cooldownDurationMin: 3,
      parts: [
        {
          name: "Workout",
          kind: "metcon",
          format: "For time",
          details: "- 10 Air Squat\n- 10 Burpee",
          timeCapMin: 12,
          estimatedDurationMin: 12,
          scoreType: "time",
          repsPerRound: null,
        },
      ],
    },
  });
}

function addScore(date: string) {
  if (!member) throw new Error("Could not create the test member.");
  const day = getDay(date);
  assert.ok(day);
  const part = day.tracks[0]?.parts.find((item) => item.kind === "metcon");
  assert.ok(part);
  upsertScore({ partId: part.id, athleteSlug: member, display: "9:00", valueNumeric: 540, notes: "" });
  return day;
}

test("copyDay duplicates the workout without its scores", () => {
  seedDay("2026-12-07", "Original");
  const source = addScore("2026-12-07");
  assert.equal(getScores(source.id).length, 1);

  copyDay("2026-12-07", "2026-12-08");

  const original = getDay("2026-12-07");
  const copy = getDay("2026-12-08");
  assert.ok(original);
  assert.ok(copy);
  assert.equal(copy.title, "Original");
  assert.equal(copy.stimulus, "Short and sharp.");
  assert.equal(copy.tracks.length, original.tracks.length);
  assert.equal(copy.tracks[0].parts.length, original.tracks[0].parts.length);
  assert.equal(copy.tracks[0].parts[0].body, original.tracks[0].parts[0].body);
  assert.notEqual(copy.tracks[0].parts[0].id, original.tracks[0].parts[0].id);
  assert.equal(getScores(copy.id).length, 0);
  assert.equal(getScores(original.id).length, 1);
});

test("moveDay moves the workout and deletes the source scores", () => {
  seedDay("2026-12-09", "Moved");
  const source = addScore("2026-12-09");
  assert.equal(getScores(source.id).length, 1);

  moveDay("2026-12-09", "2026-12-10");

  assert.equal(getDay("2026-12-09"), null);
  const moved = getDay("2026-12-10");
  assert.ok(moved);
  assert.equal(moved.title, "Moved");
  const movedPart = moved.tracks[0].parts.find((item) => item.kind === "metcon");
  assert.ok(movedPart);
  assert.equal(movedPart.body, "- 10 Air Squat\n- 10 Burpee");
  assert.equal(getScores(moved.id).length, 0);
  assert.equal(getScores(source.id).length, 0);
});

test("copyDay replaces an existing destination and its scores", () => {
  seedDay("2026-12-11", "Source");
  seedDay("2026-12-12", "Old target");
  const oldTarget = addScore("2026-12-12");
  assert.equal(getScores(oldTarget.id).length, 1);

  copyDay("2026-12-11", "2026-12-12");

  const replaced = getDay("2026-12-12");
  assert.ok(replaced);
  assert.equal(replaced.title, "Source");
  assert.equal(getScores(replaced.id).length, 0);
});

test("a transfer needs two different days", () => {
  seedDay("2026-12-15", "Same day");
  assert.throws(() => copyDay("2026-12-15", "2026-12-15"), /different day/);
  assert.throws(() => moveDay("2026-12-15", "2026-12-15"), /different day/);
  assert.ok(getDay("2026-12-15"));
});

test("rest days can be copied to another day", () => {
  markRest("2026-12-13");
  copyDay("2026-12-13", "2026-12-14");

  const rest = getDay("2026-12-14");
  assert.ok(rest);
  assert.equal(rest.status, "rest");
  assert.equal(rest.title, "Rest");
  assert.ok(getDay("2026-12-13"));
});
