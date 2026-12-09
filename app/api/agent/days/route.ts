import { agentJson, authenticateAgent } from "@/lib/agent";
import { daysInclusive, isISODate } from "@/lib/dates";
import { listDays } from "@/lib/db";

export const runtime = "nodejs";

const MAX_DAYS = 62;

export function GET(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const params = new URL(request.url).searchParams;
  const from = params.get("from") ?? "";
  const to = params.get("to") ?? "";
  if (!isISODate(from) || !isISODate(to)) {
    return agentJson({ ok: false, error: "Pick a valid date range." }, 400);
  }
  if (from > to) return agentJson({ ok: false, error: "Pick a valid date range." }, 400);
  if (daysInclusive(from, to) > MAX_DAYS) {
    return agentJson({ ok: false, error: `Date range must be ${MAX_DAYS} days or fewer.` }, 400);
  }

  const days = listDays(from, to).map((day) => ({
    date: day.date,
    title: day.title,
    status: day.status === "rest" ? "rest" : "workout",
    scoreCount: day.scoreCount,
  }));
  return agentJson({ ok: true, from, to, days });
}
