import { agentJson, authenticateAgent } from "@/lib/agent";
import { handleDayTransfer } from "@/lib/day-api";
import { refresh } from "@/lib/revalidate";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);

  const body = await request.json().catch(() => null);
  const result = handleDayTransfer(body);
  if (result.status === 200) refresh();
  return agentJson(result.body, result.status);
}
