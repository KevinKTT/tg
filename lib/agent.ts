import { timingSafeEqual } from "node:crypto";
import { env } from "./env";

export type AgentAuthResult =
  | { ok: true }
  | { ok: false; status: 401 | 503; error: string };

/**
 * The agent surface fails closed. With no AGENT_API_TOKEN configured every
 * request is unavailable, and a bad or missing bearer token is unauthorized.
 */
export function authenticateAgent(request: Request): AgentAuthResult {
  const expected = env("AGENT_API_TOKEN");
  if (!expected) {
    return { ok: false, status: 503, error: "The Agent API is not configured." };
  }
  const header = request.headers.get("authorization") ?? "";
  const match = header.match(/^Bearer\s+(.+)$/i);
  if (!match) return { ok: false, status: 401, error: "Unauthorized." };
  const provided = Buffer.from(match[1], "utf8");
  const wanted = Buffer.from(expected, "utf8");
  if (provided.length !== wanted.length || !timingSafeEqual(provided, wanted)) {
    return { ok: false, status: 401, error: "Unauthorized." };
  }
  return { ok: true };
}

/** Every agent response is JSON and never cached. */
export function agentJson(body: unknown, status = 200) {
  return Response.json(body, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
}
