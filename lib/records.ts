import { isISODate, todayISO } from "./dates";
import { athleteExists, insertPr, listMovements, upsertScore } from "./db";
import { lbFrom, normalizeScore, roundLoad } from "./scoring";

export type ScoreWriteInput = {
  athlete: string;
  partId: number;
  scoreType: string;
  minutes?: number;
  seconds?: number;
  reps?: number;
  rounds?: number;
  load?: number;
  unit?: string;
  notes?: string;
};

/** Write one athlete's score for a workout piece. Returns null when invalid. */
export function saveScoreRecord(input: ScoreWriteInput): { display: string; value: number } | null {
  if (!athleteExists(input.athlete) || !Number.isFinite(input.partId)) return null;
  const unit = input.unit === "kg" ? "kg" : "lb";
  const score = normalizeScore({
    scoreType: input.scoreType,
    minutes: input.minutes ?? NaN,
    seconds: input.seconds ?? NaN,
    reps: input.reps ?? NaN,
    rounds: input.rounds ?? NaN,
    load: input.load ?? NaN,
    unit,
  });
  if (!score) return null;
  upsertScore({
    partId: input.partId,
    athleteSlug: input.athlete,
    display: score.display,
    valueNumeric: score.value,
    notes: (input.notes ?? "").trim(),
  });
  return score;
}

export type PrWriteInput = {
  athlete: string;
  movement: string;
  date?: string;
  unit?: string;
  notes?: string;
  value?: number;
  minutes?: number;
  seconds?: number;
  rounds?: number;
  reps?: number;
};

/** Write one PR. Returns null when the athlete, movement, or value is invalid. */
export function savePrRecord(input: PrWriteInput): { display: string; value: number; unit: string } | null {
  const athlete = input.athlete.trim();
  const movementSlug = input.movement.trim();
  const date = input.date?.trim() || todayISO();
  if (!athleteExists(athlete) || !movementSlug || !isISODate(date)) return null;
  const movement = listMovements().find((item) => item.slug === movementSlug);
  if (!movement) return null;
  const notes = (input.notes ?? "").trim();
  const unit = input.unit === "kg" ? "kg" : "lb";

  if (movement.scoreKind === "load") {
    const entered = input.value ?? NaN;
    if (!Number.isFinite(entered) || entered <= 0) return null;
    const value = lbFrom(entered, unit);
    const display = `${roundLoad(entered, unit)} ${unit}`;
    insertPr({ athleteSlug: athlete, movementSlug, value, unit: "lb", display, date, notes });
    return { display, value, unit: "lb" };
  }
  if (movement.scoreKind === "time") {
    const score = normalizeScore({
      scoreType: "time",
      minutes: input.minutes ?? NaN,
      seconds: input.seconds ?? NaN,
    });
    if (!score) return null;
    insertPr({
      athleteSlug: athlete,
      movementSlug,
      value: score.value,
      unit: "sec",
      display: score.display,
      date,
      notes,
    });
    return { display: score.display, value: score.value, unit: "sec" };
  }
  if (movement.scoreKind === "rounds_reps") {
    const score = normalizeScore({
      scoreType: "rounds_reps",
      rounds: input.rounds ?? NaN,
      reps: input.reps ?? NaN,
    });
    if (!score) return null;
    insertPr({
      athleteSlug: athlete,
      movementSlug,
      value: score.value,
      unit: "rounds_reps",
      display: score.display,
      date,
      notes,
    });
    return { display: score.display, value: score.value, unit: "rounds_reps" };
  }

  const reps = input.reps ?? NaN;
  if (!Number.isFinite(reps) || reps < 0) return null;
  const value = Math.round(reps);
  insertPr({
    athleteSlug: athlete,
    movementSlug,
    value,
    unit: "reps",
    display: String(value),
    date,
    notes,
  });
  return { display: String(value), value, unit: "reps" };
}
