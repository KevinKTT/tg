import { agentJson, authenticateAgent } from "@/lib/agent";
import { saveScoreRecord } from "@/lib/records";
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
  const partId = number("partId");
  const scoreType = text("scoreType");
  if (!athlete || partId == null || !scoreType) {
    return agentJson({ ok: false, error: "Pick an athlete, a piece, and a score type." }, 400);
  }

  try {
    const result = saveScoreRecord({
      athlete,
      partId,
      scoreType,
      minutes: number("minutes"),
      seconds: number("seconds"),
      reps: number("reps"),
      rounds: number("rounds"),
      load: number("load"),
      unit: text("unit"),
      notes: text("notes"),
    });
    if (!result) return agentJson({ ok: false, error: "That score is not valid." }, 400);
    refresh();
    return agentJson({ ok: true, athlete, partId, display: result.display, value: result.value });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not save that score.";
    return agentJson({ ok: false, error: message }, 500);
  }
}
