import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { tuneDay } from "../lib/ai";
import { getDay, listEquipment, saveGeneratedDay, setOwned } from "../lib/db";
import { equipmentProfile, type MovementDose } from "../lib/engine/movements";
import type { AiWorkout } from "../lib/engine/class";
import type { DayAssignment } from "../lib/engine/planner";
import { formatText, scoreTypeForScheme, type Scheme } from "../lib/engine/scheme";
import { validateAiWorkout } from "../lib/engine/validate";
import { clockFields, parseTuneEdits, setClockField } from "../lib/tune";

process.env.DATABASE_PATH = path.join(mkdtempSync(path.join(tmpdir(), "tg-tune-")), "tg.sqlite");

const DATE = "2026-11-11";

function seedWorkout(movements: MovementDose[], scheme: Scheme = { type: "amrap", minutes: 16 }) {
  const scoreType = scoreTypeForScheme(scheme);
  saveGeneratedDay({
    date: DATE,
    title: "Jump Rope & Air Squat",
    stimulus: "Hard, but repeatable.",
    source: "programmed",
    sourceText: "",
    focus: "mixed",
    format: scheme.type,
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
          format: formatText(scheme),
          details: movements
            .map((item) => `- ${item.dose.reps ?? item.dose.cal ?? item.dose.meters ?? item.dose.seconds} ${item.id}`)
            .join("\n"),
          timeCapMin:
            scheme.type === "for_time" || scheme.type === "chipper" || scheme.type === "ladder"
              ? scheme.capMin ?? null
              : scheme.type === "amrap"
                ? scheme.minutes
                : null,
          estimatedDurationMin: 16,
          scoreType: scoreType === "none" ? "none" : scoreType,
          repsPerRound: null,
          scheme,
          movements,
        },
      ],
    },
  });
  return getDay(DATE)?.tracks[0]?.parts.find((part) => part.kind === "metcon");
}

const original: MovementDose[] = [
  { id: "single-under", dose: { reps: 50 } },
  { id: "air-squat", dose: { reps: 20 } },
];

test.beforeEach(() => {
  for (const slug of ["jump_rope", "rower", "running", "db_20lb"]) setOwned(slug, true);
});

test("a clock-only tune skips the model and keeps every movement", async () => {
  const metcon = seedWorkout(original);
  assert.ok(metcon?.id);
  const result = await tuneDay({
    date: DATE,
    note: "make it 20 minutes",
    parts: [{ part: metcon.id, clock: null, keepMovements: [0, 1] }],
  });
  assert.equal(result.title, "Jump Rope & Air Squat");

  const day = getDay(DATE);
  const tuned = day?.tracks[0]?.parts.find((part) => part.kind === "metcon");
  assert.equal(tuned?.format, "AMRAP 20");
  assert.deepEqual(tuned?.scheme, { type: "amrap", minutes: 20 });
  assert.deepEqual(tuned?.movements, original);
  assert.equal(tuned?.body, "- 50 Single-Under\n- 20 Air Squat");
  assert.equal(day?.title, "Jump Rope & Air Squat");
  assert.equal(day?.stimulus, "Hard, but repeatable.");

  const warmup = day?.tracks[0]?.parts.find((part) => part.kind === "warmup");
  const prep = day?.tracks[0]?.parts.find((part) => part.kind === "prep");
  assert.ok(warmup?.body);
  assert.match(prep?.body ?? "", /Single-Under/);
});

test("a for-time cap change is still a clock-only tune", async () => {
  const metcon = seedWorkout(original, { type: "for_time", rounds: 5, capMin: 16 });
  assert.ok(metcon?.id);
  await tuneDay({
    date: DATE,
    note: "make it 20 minutes",
    parts: [{ part: metcon.id, clock: null, keepMovements: [0, 1] }],
  });
  const tuned = getDay(DATE)?.tracks[0]?.parts.find((part) => part.kind === "metcon");
  assert.deepEqual(tuned?.scheme, { type: "for_time", rounds: 5, capMin: 20 });
  assert.equal(tuned?.timeCapSec, 1200);
  assert.deepEqual(tuned?.movements, original);
});

test("a same-format AMRAP request is a clock edit, not a rebuild", async () => {
  const metcon = seedWorkout(original);
  assert.ok(metcon?.id);
  await tuneDay({
    date: DATE,
    note: "make it a 20 minute AMRAP",
    parts: [{ part: metcon.id, clock: null, keepMovements: [0, 1] }],
  });
  const tuned = getDay(DATE)?.tracks[0]?.parts.find((part) => part.kind === "metcon");
  assert.deepEqual(tuned?.scheme, { type: "amrap", minutes: 20 });
  assert.deepEqual(tuned?.movements, original);
});

test("the note cannot change a kept row", async () => {  const metcon = seedWorkout(original);
  assert.ok(metcon?.id);
  await assert.rejects(
    tuneDay({
      date: DATE,
      note: "use the rower instead of the jump rope",
      parts: [{ part: metcon.id, clock: null, keepMovements: [0, 1] }],
    }),
    /Unlock it first/,
  );
});

test("tune rejects an empty request and an invalid clock", async () => {
  const metcon = seedWorkout(original);
  assert.ok(metcon?.id);
  await assert.rejects(
    tuneDay({ date: DATE, note: "", parts: [{ part: metcon.id, clock: null, keepMovements: [0, 1] }] }),
    /Everything is kept/,
  );
  assert.equal(parseTuneEdits([{ part: 1, clock: { type: "amrap", minutes: 0 }, keepMovements: [0] }]), null);
  assert.equal(parseTuneEdits([{ part: 1, clock: null, keepMovements: ["0"] }]), null);
  assert.equal(parseTuneEdits([{ part: 1, clock: null, keepMovements: "0" }]), null);
  assert.deepEqual(parseTuneEdits([{ part: 2, clock: null, keepMovements: [1, 1, 0] }]), [
    { part: 2, clock: null, keepMovements: [1, 0] },
  ]);
});

test("tune helpers edit the clock without touching the format", () => {
  assert.deepEqual(clockFields({ type: "for_time", rounds: 5, capMin: 16 }), [
    { key: "capMin", label: "Time cap (min)", value: 16, min: 1 },
  ]);
  assert.deepEqual(setClockField({ type: "amrap", minutes: 16 }, "minutes", 20), { type: "amrap", minutes: 20 });
  assert.deepEqual(setClockField({ type: "for_time", capMin: 16 }, "capMin", 20), { type: "for_time", capMin: 20 });
  assert.deepEqual(setClockField({ type: "emom", minutes: 12 }, "minutes", 15), { type: "emom", minutes: 15 });
});

function assignment(pinned: MovementDose[] = [{ id: "single-under", dose: { reps: 50 } }]): DayAssignment {
  return {
    date: DATE,
    focus: "mixed",
    shape: "triplet",
    domain: "medium",
    load: "moderate",
    pieces: [
      {
        kind: "metcon",
        name: "Workout",
        scheme: { type: "amrap", minutes: 12 },
        pattern: "squat",
        load: "moderate",
        modalities: ["M", "G"],
        estimatedDurationMin: 12,
        movementCount: { min: 2, max: 2 },
        pinned,
      },
    ],
    brief: "",
    seed: 1,
    avoidMovements: [],
    avoidDumbbell: false,
  };
}

function aiWorkout(movements: MovementDose[]): AiWorkout {
  return { title: "Tune", stimulus: "Hard, but repeatable.", pieces: [{ movements }] };
}

test("validation treats a missing or rescaled locked row as a hard issue", () => {
  const profile = equipmentProfile(listEquipment());
  const missing = validateAiWorkout({
    assignment: assignment(),
    ai: aiWorkout([
      { id: "air-squat", dose: { reps: 20 } },
      { id: "row", dose: { cal: 10 } },
    ]),
    profile,
  });
  assert.ok(missing.some((issue) => /locked/.test(issue.message)));

  const rescaled = validateAiWorkout({
    assignment: assignment(),
    ai: aiWorkout([
      { id: "single-under", dose: { reps: 40 } },
      { id: "air-squat", dose: { reps: 20 } },
    ]),
    profile,
  });
  assert.ok(rescaled.some((issue) => /locked at its current dose/.test(issue.message)));

  const reordered = validateAiWorkout({
    assignment: assignment([
      { id: "single-under", dose: { reps: 50 } },
      { id: "air-squat", dose: { reps: 20 } },
    ]),
    ai: aiWorkout([
      { id: "air-squat", dose: { reps: 20 } },
      { id: "single-under", dose: { reps: 50 } },
    ]),
    profile,
  });
  assert.ok(reordered.some((issue) => /current order/.test(issue.message)));
});
