import { deleteDay, getDay, getScores, markRest, ScoreClearRequiredError } from "./db";

function dayScoreCount(date: string): number {
  const day = getDay(date);
  return day ? getScores(day.id).length : 0;
}

/**
 * Turn a date into a rest day. Scores belong to the old workout and are deleted
 * with it, so the caller must confirm first when any exist.
 */
export function setRestDay(input: { date: string; confirmScores?: boolean }): { clearedScores: number } {
  const count = dayScoreCount(input.date);
  if (count > 0 && !input.confirmScores) throw new ScoreClearRequiredError(count);
  markRest(input.date);
  return { clearedScores: count };
}

/**
 * Delete a day and everything under it. Returns `removed: false` when there is
 * no day on that date so callers can choose their own 404 behavior. Scores are
 * deleted with the day and need confirmation first.
 */
export function removeDayData(input: { date: string; confirmScores?: boolean }): {
  removed: boolean;
  clearedScores: number;
} {
  const day = getDay(input.date);
  if (!day) return { removed: false, clearedScores: 0 };
  const count = getScores(day.id).length;
  if (count > 0 && !input.confirmScores) throw new ScoreClearRequiredError(count);
  deleteDay(input.date);
  return { removed: true, clearedScores: count };
}
