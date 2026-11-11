import { beautifyWorkoutText } from "@/lib/ai";

export const runtime = "nodejs";
export const maxDuration = 120;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { text?: unknown } | null;
  const text = typeof body?.text === "string" ? body.text.slice(0, 20_000) : "";
  if (!text.trim()) {
    return Response.json({ ok: false, error: "Paste a workout first." }, { status: 400 });
  }
  try {
    const result = await beautifyWorkoutText(text);
    return Response.json({ ok: true, ...result });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not format that workout.";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
