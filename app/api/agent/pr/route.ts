import { agentJson, authenticateAgent } from "@/lib/agent";
import { savePrRecord } from "@/lib/records";
import { refresh } from "@/lib/revalidate";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const text = (key: string) => (typeof body?.[key] === "string" ? (body[key] as string).trim() : "");
  const number = (key: string) =>
    typeof body?.[key] === "number" && Number.isFinite(body[key]) ? (body[key] as number) : undefined;

  const athlete = text("athlete");
  const movement = text("movement");
  if (!athlete || !movement) {
    return agentJson({ ok: false, error: "Pick an athlete and a movement." }, 400);
  }

  try {
    const pr = savePrRecord({
      athlete,
      movement,
      date: text("date"),
      unit: text("unit"),
      notes: text("notes"),
      value: number("value"),
      minutes: number("minutes"),
      seconds: number("seconds"),
      rounds: number("rounds"),
      reps: number("reps"),
    });
    if (!pr) return agentJson({ ok: false, error: "That PR is not valid." }, 400);
    refresh();
    return agentJson({
      ok: true,
      pr,
      athlete: pr.athleteSlug,
      movement: pr.movementSlug,
      display: pr.display,
      value: pr.value,
      unit: pr.unit,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save that PR.";
    return agentJson({ ok: false, error: message }, 500);
  }
}
