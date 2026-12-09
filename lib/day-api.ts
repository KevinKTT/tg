import { parseWorkoutText } from "./ai";
import { isISODate } from "./dates";
import { copyDay, dayHasScores, getDay, getScores, listEquipment, moveDay, ScoreClearRequiredError } from "./db";
import { normalizeDraft } from "./day-draft";
import { saveDraftDay } from "./day-save";
import { scoreTypeForScheme } from "./engine/scheme";

export type ApiResult = {
  status: number;
  body: Record<string, unknown>;
};

const HERO = new Set(["strength", "metcon", "skill"]);

function failure(status: number, error: string, extra?: Record<string, unknown>): ApiResult {
  return { status, body: { ok: false, error, ...extra } };
}

export function handleDaySave(raw: unknown): ApiResult {
  const body = (raw ?? null) as {
    date?: unknown;
    draft?: unknown;
    confirmScores?: unknown;
  } | null;
  const date = typeof body?.date === "string" && isISODate(body.date) ? body.date : null;
  if (!date) return failure(400, "Pick a valid date.");
  const draft = normalizeDraft(body?.draft);
  if (!draft) {
    return failure(400, "Add at least one movement to every piece and check the scheme fields.");
  }
  const confirmScores = Boolean(body?.confirmScores);
  const day = getDay(date);
  if (day && day.status !== "rest" && dayHasScores(date) && !confirmScores) {
    const track = day.tracks.find((item) => item.track === "day") ?? day.tracks[0];
    const existing = new Map((track?.parts ?? []).filter((part) => HERO.has(part.kind)).map((part) => [part.id, part]));
    const incoming = new Map(
      draft.pieces.flatMap((piece) => (piece.id ? [[piece.id, scoreTypeForScheme(piece.scheme)] as const] : [])),
    );
    const affected = new Set<number>();
    for (const [id, part] of existing) {
      if (!incoming.has(id) || incoming.get(id) !== part.scoreType) affected.add(id);
    }
    const count = getScores(day.id).filter((score) => affected.has(score.partId)).length;
    if (count > 0) {
      return failure(409, `Saving will clear ${count} logged score${count === 1 ? "" : "s"}. Confirm to continue.`, {
        code: "scores",
        count,
      });
    }
  }
  try {
    const result = saveDraftDay({
      date,
      draft,
      items: listEquipment(),
      confirmScores,
      focus: day?.focus,
    });
    return { status: 200, body: { ok: true, clearedScores: result.clearedScores, title: result.plan.title } };
  } catch (error) {
    if (error instanceof ScoreClearRequiredError) {
      return failure(409, `Saving will clear ${error.count} logged score${error.count === 1 ? "" : "s"}. Confirm to continue.`, {
        code: "scores",
        count: error.count,
      });
    }
    const message = error instanceof Error ? error.message : "Could not save the workout.";
    return failure(500, message);
  }
}

function scoreLabel(count: number) {
  return `${count} logged score${count === 1 ? "" : "s"}`;
}

export function handleDayTransfer(raw: unknown): ApiResult {
  const body = (raw ?? null) as {
    from?: unknown;
    to?: unknown;
    mode?: unknown;
    confirmOverwrite?: unknown;
    confirmSourceScores?: unknown;
  } | null;

  const from = typeof body?.from === "string" && isISODate(body.from) ? body.from : null;
  const to = typeof body?.to === "string" && isISODate(body.to) ? body.to : null;
  const mode = body?.mode === "move" || body?.mode === "copy" ? body.mode : null;
  if (!from || !to || !mode) return failure(400, "Pick a valid day and action.");
  if (from === to) return failure(400, "Pick a different day.");

  const source = getDay(from);
  if (!source) return failure(404, "There is no workout on that day.");

  const sourceScores = getScores(source.id).length;
  if (mode === "move" && sourceScores > 0 && !Boolean(body?.confirmSourceScores)) {
    return failure(409, `Moving this day will delete ${scoreLabel(sourceScores)}.`, {
      code: "source-scores",
      count: sourceScores,
    });
  }

  const target = getDay(to);
  if (target && !Boolean(body?.confirmOverwrite)) {
    const targetScores = getScores(target.id).length;
    const targetLabel = target.status === "rest" ? "a rest day" : "a workout";
    const scores = targetScores > 0 ? ` with ${scoreLabel(targetScores)}` : "";
    return failure(409, `${to} already has ${targetLabel}${scores}.`, {
      code: "exists",
      title: target.title,
      status: target.status,
      scoreCount: targetScores,
    });
  }

  try {
    if (mode === "move") moveDay(from, to);
    else copyDay(from, to);
    return { status: 200, body: { ok: true, to } };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not move the workout.";
    return failure(500, message);
  }
}

export function handleDayParse(raw: unknown): ApiResult {
  const body = (raw ?? null) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.slice(0, 20_000) : "";
  if (!text.trim()) return failure(400, "Paste a workout first.");
  try {
    const result = parseWorkoutText(text);
    return { status: 200, body: { ok: true, ...result } };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not parse that workout.";
    return failure(400, message);
  }
}
