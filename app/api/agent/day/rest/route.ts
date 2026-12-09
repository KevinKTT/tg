import { agentJson, authenticateAgent } from "@/lib/agent";
import { isISODate } from "@/lib/dates";
import { setRestDay } from "@/lib/day-actions";
import { ScoreClearRequiredError } from "@/lib/db";
import { refresh } from "@/lib/revalidate";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const body = (await request.json().catch(() => null)) as {
    date?: unknown;
    confirmScores?: unknown;
  } | null;
  const date = typeof body?.date === "string" && isISODate(body.date) ? body.date : null;
  if (!date) return agentJson({ ok: false, error: "Pick a valid date." }, 400);

  try {
    const result = setRestDay({ date, confirmScores: Boolean(body?.confirmScores) });
    refresh();
    return agentJson({ ok: true, date, status: "rest", clearedScores: result.clearedScores });
  } catch (error) {
    if (error instanceof ScoreClearRequiredError) {
      return agentJson(
        {
          ok: false,
          code: "scores",
          count: error.count,
          error: `Marking this day as rest will clear ${error.count} logged score${error.count === 1 ? "" : "s"}. Confirm to continue.`,
        },
        409,
      );
    }
    const message = error instanceof Error ? error.message : "Could not set the rest day.";
    return agentJson({ ok: false, error: message }, 500);
  }
}
