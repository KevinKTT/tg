import { handleDayTransfer } from "@/lib/day-api";
import { refresh } from "@/lib/revalidate";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const result = handleDayTransfer(body);
  if (result.status === 200) refresh();
  return Response.json(result.body, { status: result.status });
}
