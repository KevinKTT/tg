import { isISODate, todayISO } from "./dates";
import { athleteExists, getPr, insertPr, listMovements, updatePr, upsertScore, type PrRow } from "./db";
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

export type PrUpdateInput = {
  athlete?: string;
  movement?: string;
  date?: string;
  unit?: string;
  notes?: string;
  value?: number;
  minutes?: number;
  seconds?: number;
  rounds?: number;
  reps?: number;
};

type PrFields = Omit<PrRow, "id">;

/**
 * Turn an entered PR into the row shape stored in the database. The movement's
 * score kind decides which fields matter, so create and update share this.
 */
function buildPrFields(input: PrWriteInput): PrFields | null {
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
    return {
      athleteSlug: athlete,
      movementSlug,
      value: lbFrom(entered, unit),
      unit: "lb",
      display: `${roundLoad(entered, unit)} ${unit}`,
      date,
      notes,
    };
  }
  if (movement.scoreKind === "time") {
    const score = normalizeScore({
      scoreType: "time",
      minutes: input.minutes ?? NaN,
      seconds: input.seconds ?? NaN,
    });
    if (!score) return null;
    return { athleteSlug: athlete, movementSlug, value: score.value, unit: "sec", display: score.display, date, notes };
  }
  if (movement.scoreKind === "rounds_reps") {
    const score = normalizeScore({
      scoreType: "rounds_reps",
      rounds: input.rounds ?? NaN,
      reps: input.reps ?? NaN,
    });
    if (!score) return null;
    return {
      athleteSlug: athlete,
      movementSlug,
      value: score.value,
      unit: "rounds_reps",
      display: score.display,
      date,
      notes,
    };
  }

  const reps = input.reps ?? NaN;
  if (!Number.isFinite(reps) || reps < 0) return null;
  const value = Math.round(reps);
  return { athleteSlug: athlete, movementSlug, value, unit: "reps", display: String(value), date, notes };
}

/** Write one PR. Returns null when the athlete, movement, or value is invalid. */
export function savePrRecord(input: PrWriteInput): PrRow | null {
  const fields = buildPrFields(input);
  if (!fields) return null;
  const id = insertPr(fields);
  return { id, ...fields };
}

export type PrUpdateResult =
  | { status: "ok"; pr: PrRow }
  | { status: "missing" }
  | { status: "invalid" };

/**
 * Update a PR in place. Scoring inputs re-derive value/unit/display through the
 * same rules as create. Without scoring inputs the stored score is preserved,
 * but the movement cannot change because its score kind may differ.
 */
export function updatePrRecord(id: number, input: PrUpdateInput): PrUpdateResult {
  const existing = getPr(id);
  if (!existing) return { status: "missing" };

  if (input.date !== undefined && !input.date.trim()) return { status: "invalid" };

  const hasScoreInput =
    input.value !== undefined ||
    input.minutes !== undefined ||
    input.seconds !== undefined ||
    input.rounds !== undefined ||
    input.reps !== undefined;

  if (!hasScoreInput) {
    const athleteSlug = (input.athlete ?? existing.athleteSlug).trim();
    const movementSlug = (input.movement ?? existing.movementSlug).trim();
    const date = (input.date ?? existing.date).trim();
    if (!athleteExists(athleteSlug) || !isISODate(date)) return { status: "invalid" };
    if (!listMovements().some((movement) => movement.slug === movementSlug)) return { status: "invalid" };
    if (movementSlug !== existing.movementSlug) return { status: "invalid" };
    const pr: PrRow = {
      ...existing,
      athleteSlug,
      movementSlug,
      date,
      notes: (input.notes ?? existing.notes).trim(),
    };
    return updatePr(pr) ? { status: "ok", pr } : { status: "missing" };
  }

  const fields = buildPrFields({
    athlete: input.athlete ?? existing.athleteSlug,
    movement: input.movement ?? existing.movementSlug,
    date: input.date ?? existing.date,
    unit: input.unit,
    notes: input.notes ?? existing.notes,
    value: input.value,
    minutes: input.minutes,
    seconds: input.seconds,
    rounds: input.rounds,
    reps: input.reps,
  });
  if (!fields) return { status: "invalid" };
  const pr: PrRow = { id, ...fields };
  return updatePr(pr) ? { status: "ok", pr } : { status: "missing" };
}
