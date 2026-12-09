import spec from "@/lib/agent-openapi.json";

export const runtime = "nodejs";

export function GET() {
  return Response.json(spec, {
    headers: { "Cache-Control": "no-store" },
  });
}
