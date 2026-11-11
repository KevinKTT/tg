import { revalidatePath } from "next/cache";
import { isISODate } from "@/lib/dates";
import { dayHasScores, getDay, getScores, listEquipment, ScoreClearRequiredError } from "@/lib/db";
import { normalizeDraft } from "@/lib/day-draft";
import { saveDraftDay } from "@/lib/day-save";
import { scoreTypeForScheme } from "@/lib/engine/scheme";

export const runtime = "nodejs";
export const maxDuration = 60;

const HERO = new Set(["strength", "metcon", "skill"]);

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    date?: unknown;
    draft?: unknown;
    confirmScores?: unknown;
  } | null;
  const date = typeof body?.date === "string" && isISODate(body.date) ? body.date : null;
  if (!date) return Response.json({ ok: false, error: "Pick a valid date." }, { status: 400 });
  const draft = normalizeDraft(body?.draft);
  if (!draft) {
    return Response.json(
      { ok: false, error: "Add at least one movement to every piece and check the scheme fields." },
      { status: 400 },
    );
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
      return Response.json(
        {
          ok: false,
          code: "scores",
          count,
          error: `Saving will clear ${count} logged score${count === 1 ? "" : "s"}. Confirm to continue.`,
        },
        { status: 409 },
      );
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
    revalidatePath("/", "layout");
    return Response.json({ ok: true, clearedScores: result.clearedScores, title: result.plan.title });
  } catch (error) {
    if (error instanceof ScoreClearRequiredError) {
      return Response.json(
        {
          ok: false,
          code: "scores",
          count: error.count,
          error: `Saving will clear ${error.count} logged score${error.count === 1 ? "" : "s"}. Confirm to continue.`,
        },
        { status: 409 },
      );
    }
    const message = error instanceof Error ? error.message : "Could not save the workout.";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
