import { agentJson, authenticateAgent } from "@/lib/agent";
import { listAthleteSummaries } from "@/lib/db";

export const runtime = "nodejs";

export function GET(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);
  return agentJson({ ok: true, athletes: listAthleteSummaries() });
}
