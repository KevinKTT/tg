import { isISODate } from "@/lib/dates";
import { listEquipment } from "@/lib/db";
import { normalizeDraft } from "@/lib/day-draft";
import { generateDraftBlocks } from "@/lib/day-save";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const body = (await request.json().catch(() => null)) as { date?: unknown; draft?: unknown } | null;
  const date = typeof body?.date === "string" && isISODate(body.date) ? body.date : null;
  if (!date) return Response.json({ ok: false, error: "Pick a valid date." }, { status: 400 });
  const draft = normalizeDraft(body?.draft);
  if (!draft) {
    return Response.json({ ok: false, error: "Add at least one piece with a movement first." }, { status: 400 });
  }
  try {
    const blocks = generateDraftBlocks({ date, draft, items: listEquipment() });
    return Response.json({ ok: true, ...blocks });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Could not generate the warm-up.";
    return Response.json({ ok: false, error: message }, { status: 500 });
  }
}
