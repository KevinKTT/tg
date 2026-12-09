import { agentJson, authenticateAgent } from "@/lib/agent";
import { deletePr, getPr } from "@/lib/db";
import { updatePrRecord, type PrUpdateInput } from "@/lib/records";
import { refresh } from "@/lib/revalidate";

export const runtime = "nodejs";

type RouteContext = { params: Promise<{ id: string }> };

class InvalidBody extends Error {}

function parseId(raw: string): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function optionalText(body: Record<string, unknown> | null, key: string): string | undefined {
  const value = body?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new InvalidBody();
  return value;
}

function optionalNumber(body: Record<string, unknown> | null, key: string): number | undefined {
  const value = body?.[key];
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isFinite(value)) throw new InvalidBody();
  return value;
}

export async function GET(request: Request, context: RouteContext) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const id = parseId((await context.params).id);
  if (id == null) return agentJson({ ok: false, error: "Pick a valid PR id." }, 400);
  const pr = getPr(id);
  if (!pr) return agentJson({ ok: false, error: "There is no PR with that id." }, 404);
  return agentJson({ ok: true, pr });
}

export async function PATCH(request: Request, context: RouteContext) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const id = parseId((await context.params).id);
  if (id == null) return agentJson({ ok: false, error: "Pick a valid PR id." }, 400);

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  let input: PrUpdateInput;
  try {
    input = {
      athlete: optionalText(body, "athlete"),
      movement: optionalText(body, "movement"),
      date: optionalText(body, "date"),
      unit: optionalText(body, "unit"),
      notes: optionalText(body, "notes"),
      value: optionalNumber(body, "value"),
      minutes: optionalNumber(body, "minutes"),
      seconds: optionalNumber(body, "seconds"),
      rounds: optionalNumber(body, "rounds"),
      reps: optionalNumber(body, "reps"),
    };
  } catch (error) {
    if (error instanceof InvalidBody) {
      return agentJson({ ok: false, error: "PR fields must use the documented types." }, 400);
    }
    throw error;
  }

  const result = updatePrRecord(id, input);
  if (result.status === "missing") return agentJson({ ok: false, error: "There is no PR with that id." }, 404);
  if (result.status === "invalid") return agentJson({ ok: false, error: "That PR update is not valid." }, 400);
  refresh();
  return agentJson({ ok: true, pr: result.pr });
}

export async function DELETE(request: Request, context: RouteContext) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const id = parseId((await context.params).id);
  if (id == null) return agentJson({ ok: false, error: "Pick a valid PR id." }, 400);
  if (!getPr(id)) return agentJson({ ok: false, error: "There is no PR with that id." }, 404);
  deletePr(id);
  refresh();
  return agentJson({ ok: true, id });
}
