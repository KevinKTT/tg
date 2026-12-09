import spec from "@/public/agent-openapi.json";
import { agentJson, authenticateAgent } from "@/lib/agent";

export const runtime = "nodejs";

export function GET(request: Request) {
  const auth = authenticateAgent(request);
  if (!auth.ok) return agentJson({ ok: false, error: auth.error }, auth.status);
  return agentJson(spec);
}
