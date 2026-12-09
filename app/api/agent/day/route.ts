import { agentJson, authenticateAgent } from "@/lib/agent";
import { isISODate } from "@/lib/dates";
import { draftFromDay } from "@/lib/day-draft";
import { getDay, getScores } from "@/lib/db";

export const runtime = "nodejs";

export function GET(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const date = new URL(request.url).searchParams.get("date") ?? "";
  if (!isISODate(date)) return agentJson({ ok: false, error: "Pick a valid date." }, 400);

  const day = getDay(date);
  if (!day) return agentJson({ ok: false, error: "There is no workout on that day." }, 404);

  const track = day.tracks.find((item) => item.track === "day") ?? day.tracks[0];
  const draft = draftFromDay({
    title: day.title,
    stimulus: day.stimulus,
    parts: track?.parts ?? [],
  });

  return agentJson({
    ok: true,
    date: day.date,
    status: day.status === "rest" ? "rest" : "workout",
    title: day.title,
    scoreCount: getScores(day.id).length,
    draft,
  });
}
