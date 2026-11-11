import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { parseWorkoutText } from "../lib/ai";
import {
  dosesOptional,
  draftFromDay,
  normalizeDraft,
  schemeForType,
  setSchemeField,
  type DayDraft,
} from "../lib/day-draft";
import { buildDraftPlan, saveDraftDay } from "../lib/day-save";
import { addAthlete, getDay, getScores, listEquipment, saveGeneratedDay, setOwned, upsertScore } from "../lib/db";

process.env.DATABASE_PATH = path.join(mkdtempSync(path.join(tmpdir(), "tg-builder-")), "tg.sqlite");

const DATE = "2026-11-13";

function seedDay() {
  saveGeneratedDay({
    date: DATE,
    title: "Original",
    stimulus: "Hard, but repeatable.",
    source: "programmed",
    sourceText: "",
    focus: "mixed",
    format: "amrap",
    snapshot: "[]",
    track: {
      summary: "Equipment: jump rope",
      warmup: "- 3 min easy jog",
      warmupDurationMin: 5,
      prep: "- 5 Air Squat",
      prepDurationMin: 3,
      cooldown: "- 30 sec hamstring stretch",
      cooldownDurationMin: 3,
      parts: [
        {
          name: "Workout",
          kind: "metcon",
          format: "AMRAP 12",
          details: "- 20 Air Squat",
          timeCapMin: 12,
          estimatedDurationMin: 12,
          scoreType: "rounds_reps",
          repsPerRound: null,
          scheme: { type: "amrap", minutes: 12 },
          movements: [{ id: "air-squat", dose: { reps: 20 } }],
        },
      ],
    },
  });
  return getDay(DATE)?.tracks[0]?.parts.find((part) => part.kind === "metcon");
}

function draftFor(partId: number, scheme: DayDraft["pieces"][number]["scheme"]): DayDraft {
  return {
    title: "Edited in the garage",
    stimulus: "Same effort.",
    warmup: ["3 min easy jog"],
    prep: [],
    cooldown: ["Walk it out"],
    pieces: [
      {
        id: partId,
        kind: "metcon",
        name: "Workout",
        scheme,
        movements: [{ id: "air-squat", dose: { reps: 20 } }],
      },
    ],
  };
}

test.beforeEach(() => {
  for (const slug of ["jump_rope", "rower", "running", "db_20lb"]) setOwned(slug, true);
});

test("the deterministic parser reads an AMRAP list", () => {
  const { draft, warnings } = parseWorkoutText("AMRAP 20: 10 cal row, 20 air squats, 10 burpees");
  assert.equal(warnings.length, 0);
  assert.equal(draft.pieces.length, 1);
  const piece = draft.pieces[0];
  assert.deepEqual(piece.scheme, { type: "amrap", minutes: 20 });
  assert.deepEqual(
    piece.movements.map((movement) => movement.id),
    ["row", "air-squat", "burpee"],
  );
  assert.deepEqual(piece.movements[0].dose, { cal: 10 });
  assert.deepEqual(piece.movements[1].dose, { reps: 20 });
});

test("the parser splits warm-up, workout, and cool-down sections", () => {
  const { draft } = parseWorkoutText(`Warm-up:
3 min easy jog
10 air squats
Workout:
5 rounds for time
400m run
20 wall balls
Cool-down:
30 sec hamstring stretch`);
  assert.deepEqual(draft.warmup, ["3 min easy jog", "10 air squats"]);
  assert.deepEqual(draft.cooldown, ["30 sec hamstring stretch"]);
  assert.equal(draft.pieces.length, 1);
  assert.deepEqual(draft.pieces[0].scheme, { type: "for_time", rounds: 5 });
  assert.deepEqual(
    draft.pieces[0].movements.map((movement) => movement.id),
    ["run", "wall-ball"],
  );
});

test("the parser reads EMOM minute lines", () => {
  const { draft } = parseWorkoutText("EMOM 10:\nMinute 1: 10 cal row\nMinute 2: 15 air squats");
  assert.deepEqual(draft.pieces[0].scheme, { type: "emom", minutes: 10, everySec: 60 });
  assert.deepEqual(
    draft.pieces[0].movements.map((movement) => movement.id),
    ["row", "air-squat"],
  );
});

test("the parser reads a strength line and a custom movement", () => {  const strength = parseWorkoutText("Strength:\n5x5 Back Squat").draft;
  assert.deepEqual(strength.pieces[0].scheme, { type: "strength", sets: 5, reps: "5", intent: "moderate" });
  assert.deepEqual(strength.pieces[0].movements, [{ id: "back_squat", dose: {} }]);

  const custom = parseWorkoutText("AMRAP 12: 10 flarble flips, 20 air squats").draft;
  assert.equal(custom.pieces[0].movements[0].id, "note-flarble-flips");
  assert.deepEqual(custom.pieces[0].movements[0].dose, { reps: 10 });
});

test("scheme helpers switch formats and parse fields", () => {
  assert.deepEqual(schemeForType("rounds"), { type: "for_time", rounds: 5 });
  assert.deepEqual(schemeForType("emom"), { type: "emom", minutes: 10, everySec: 60 });
  assert.deepEqual(setSchemeField({ type: "amrap", minutes: 12 }, "minutes", "20"), { type: "amrap", minutes: 20 });
  assert.deepEqual(setSchemeField({ type: "for_time", capMin: 16 }, "repScheme", "21-15-9"), {
    type: "for_time",
    capMin: 16,
    repScheme: [21, 15, 9],
  });
  assert.equal(dosesOptional({ type: "for_time", repScheme: [21, 15, 9] }), true);
  assert.equal(dosesOptional({ type: "amrap", minutes: 12 }), false);
});

test("normalizeDraft rejects an invalid scheme and empty pieces", () => {
  const valid = draftFor(1, { type: "amrap", minutes: 12 });
  assert.ok(normalizeDraft(valid));
  assert.equal(normalizeDraft({ ...valid, pieces: [{ ...valid.pieces[0], scheme: { type: "amrap", minutes: 0 } }] }), null);
  assert.equal(
    normalizeDraft({ ...valid, pieces: [{ ...valid.pieces[0], movements: [{ id: "", dose: {} }] }] }),
    null,
  );
});

test("a manual edit preserves scores when the score type stays the same", () => {
  addAthlete({ name: "Kai", initials: "KT", sex: "m" });
  const metcon = seedDay();
  assert.ok(metcon?.id);
  upsertScore({ partId: metcon.id, athleteSlug: "kai", display: "5 rounds", valueNumeric: 5, notes: "" });

  const result = saveDraftDay({
    date: DATE,
    draft: draftFor(metcon.id, { type: "amrap", minutes: 12 }),
    items: listEquipment(),
    confirmScores: false,
  });
  assert.equal(result.clearedScores, 0);
  const day = getDay(DATE);
  assert.ok(day);
  assert.equal(day.title, "Edited in the garage");
  assert.equal(getScores(day.id).length, 1);
  assert.equal(day.tracks[0]?.parts.find((part) => part.kind === "metcon")?.format, "AMRAP 12");
});

test("a score-type change clears only that piece's scores", () => {
  const metcon = seedDay();
  assert.ok(metcon?.id);
  upsertScore({ partId: metcon.id, athleteSlug: "kai", display: "5 rounds", valueNumeric: 5, notes: "" });

  const result = saveDraftDay({
    date: DATE,
    draft: draftFor(metcon.id, { type: "emom", minutes: 12 }),
    items: listEquipment(),
    confirmScores: true,
  });
  assert.equal(result.clearedScores, 1);
  const day = getDay(DATE);
  assert.ok(day);
  assert.equal(getScores(day.id).length, 0);
  assert.equal(day.tracks[0]?.parts.find((part) => part.kind === "metcon")?.format, "EMOM 12");
});

test("empty blocks are generated from the workout", () => {
  const draft = draftFor(1, { type: "amrap", minutes: 12 });
  draft.warmup = [];
  draft.prep = [];
  draft.cooldown = [];
  const { plan } = buildDraftPlan({ date: DATE, draft, items: listEquipment() });
  assert.ok(plan.warmup.length > 0);
  assert.match(plan.prep, /Air Squat/);
  assert.ok(plan.cooldown.length > 0);
});

test("a piece cue survives the draft round trip", () => {
  const draft = draftFromDay({
    title: "",
    stimulus: "",
    parts: [
      {
        id: 1,
        kind: "metcon",
        name: "Workout",
        format: "AMRAP 12",
        body: "Weight vest\n- 20 Air Squat",
        timeCapSec: 12,
        scoreType: "rounds_reps",
        scheme: { type: "amrap", minutes: 12 },
        movements: [{ id: "air-squat", dose: { reps: 20 } }],
      },
    ],
  });
  assert.equal(draft.pieces[0].cue, "Weight vest");
});

test("round-tripping an EMOM does not duplicate its rotation note", () => {  const draft: DayDraft = {
    title: "EMOM",
    stimulus: "",
    warmup: ["3 min jog"],
    prep: [],
    cooldown: ["Walk"],
    pieces: [
      {
        kind: "metcon",
        name: "Workout",
        scheme: { type: "emom", minutes: 10 },
        movements: [
          { id: "row", dose: { cal: 10 } },
          { id: "air-squat", dose: { reps: 15 } },
        ],
      },
    ],
  };
  const { track } = buildDraftPlan({ date: DATE, draft, items: listEquipment() });
  const body = track.parts[0]?.details ?? "";
  assert.match(body, /Alternate movements/);
  const again = draftFromDay({
    title: "EMOM",
    stimulus: "",
    parts: [
      {
        id: 1,
        kind: "metcon",
        name: "Workout",
        format: "EMOM 10",
        body,
        timeCapSec: null,
        scoreType: "done",
        scheme: { type: "emom", minutes: 10 },
        movements: draft.pieces[0].movements,
      },
    ],
  });
  assert.equal(again.pieces[0].cue, undefined);
});
