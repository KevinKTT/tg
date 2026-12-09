import { handleDayParse } from "@/lib/day-api";

export const runtime = "nodejs";
export const maxDuration = 30;

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const result = handleDayParse(body);
  return Response.json(result.body, { status: result.status });
}
