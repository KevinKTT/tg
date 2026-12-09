import { agentJson, authenticateAgent } from "@/lib/agent";
import { listPrs } from "@/lib/db";

export const runtime = "nodejs";

const DEFAULT_LIMIT = 200;
const MAX_LIMIT = 500;

export function GET(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const params = new URL(request.url).searchParams;
  const athlete = params.get("athlete")?.trim() ?? "";
  const movement = params.get("movement")?.trim() ?? "";
  const rawLimit = params.get("limit");
  const limit = rawLimit == null || rawLimit === "" ? DEFAULT_LIMIT : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    return agentJson({ ok: false, error: `Limit must be between 1 and ${MAX_LIMIT}.` }, 400);
  }

  const prs = listPrs()
    .filter((pr) => (!athlete || pr.athleteSlug === athlete) && (!movement || pr.movementSlug === movement))
    .slice(0, limit);
  return agentJson({ ok: true, prs });
}
