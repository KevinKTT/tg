import { revalidatePath } from "next/cache";

/**
 * Invalidate the cached pages after a write. Route handlers call this inside a
 * real request. A direct call outside Next (for example from a unit test) has no
 * static generation store, so the failure is ignored instead of masking the
 * write that already happened.
 */
export function refresh() {
  try {
    revalidatePath("/", "layout");
  } catch {
    // No request store (tests, scripts). There is nothing to revalidate.
  }
}
