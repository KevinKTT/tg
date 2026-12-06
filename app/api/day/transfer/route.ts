import { revalidatePath } from "next/cache";
import { isISODate } from "@/lib/dates";
import { copyDay, getDay, getScores, moveDay } from "@/lib/db";

export const runtime = "nodejs";

function scoreLabel(count: number) {
  return `${count} logged score${count === 1 ? "" : "s"}`;
}

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as {
    from?: unknown;
    to?: unknown;
    mode?: unknown;
    confirmOverwrite?: unknown;
    confirmSourceScores?: unknown;
  } | null;

  const from = typeof body?.from === "string" && isISODate(body.from) ? body.from : null;
  const to = typeof body?.to === "string" && isISODate(body.to) ? body.to : null;
  const mode = body?.mode === "move" || body?.mode === "copy" ? body.mode : null;
  if (!from || !to || !mode) {
    return Response.json({ ok: false, error: "Pick a valid day and action." }, { status: 400 });
  }
  if (from === to) {
    return Response.json({ ok: false, error: "Pick a different day." }, { status: 400 });
  }

  const source = getDay(from);
  if (!source) {
    return Response.json({ ok: false, error: "There is no workout on that day." }, { status: 404 });
  }

  const sourceScores = getScores(source.id).length;
  if (mode === "move" && sourceScores > 0 && !Boolean(body?.confirmSourceScores)) {
    return Response.json(
      {
        ok: false,
        code: "source-scores",
        count: sourceScores,
        error: `Moving this day will delete ${scoreLabel(sourceScores)}.`,
      },
      { status: 409 },
    );
  }

  const target = getDay(to);
  if (target && !Boolean(body?.confirmOverwrite)) {
    const targetScores = getScores(target.id).length;
    const targetLabel = target.status === "rest" ? "a rest day" : "a workout";
    const scores = targetScores > 0 ? ` with ${scoreLabel(targetScores)}` : "";
    return Response.json(
      {
        ok: false,
        code: "exists",
        title: target.title,
        status: target.status,
        scoreCount: targetScores,
        error: `${to} already has ${targetLabel}${scores}.`,
      },
      { status: 409 },
    );
  }

  try {
    if (mode === "move") moveDay(from, to);
    else copyDay(from, to);
    revalidatePath("/", "layout");
    return Response.json({ ok: true, to });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not move the workout.";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
