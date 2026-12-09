import { agentJson, authenticateAgent } from "@/lib/agent";
import { handleDayParse } from "@/lib/day-api";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const body = await request.json().catch(() => null);
  const result = handleDayParse(body);
  return agentJson(result.body, result.status);
}
