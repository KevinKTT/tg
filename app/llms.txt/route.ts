import { AGENT_LLMS_TEXT } from "@/lib/llms";

export const runtime = "nodejs";

export function GET() {
  return new Response(AGENT_LLMS_TEXT, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
    },
  });
}
