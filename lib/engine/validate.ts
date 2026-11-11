import {
  doseInRange,
  doseRangeFor,
  isAdvancedSkill,
  movementById,
  movementEligible,
  type Dose,
  type EquipmentProfile,
} from "./movements";
import type { AiWorkout } from "./class";
import type { DayAssignment } from "./planner";
import { isFiller, programmingPattern, slotLabel, slotMatches } from "./roles";
import { scoreTypeForScheme } from "./scheme";

export type ValidationIssue = {
  path: string;
  message: string;
};

export function validateAiWorkout(input: {
  assignment: DayAssignment;
  ai: AiWorkout;
  profile: EquipmentProfile;
}): ValidationIssue[] {
  const { assignment, ai, profile } = input;
  const issues: ValidationIssue[] = [];
  if (!ai.title.trim()) issues.push({ path: "title", message: "Add a workout title." });
  if (ai.title.length > 60) issues.push({ path: "title", message: "Keep the title under 60 characters." });
  if (!ai.stimulus.trim()) issues.push({ path: "stimulus", message: "Add a one-line stimulus." });
  if (ai.stimulus.length > 140) issues.push({ path: "stimulus", message: "Keep the stimulus under 140 characters." });
  if (/\b\d+\s*(?:min|mins|minute|minutes|sec|secs|second|seconds)\b/i.test(ai.stimulus)) {
    issues.push({ path: "stimulus", message: "The stimulus describes effort, never a time estimate." });
  }
  if (ai.pieces.length !== assignment.pieces.length) {
    issues.push({
      path: "pieces",
      message: `Return exactly ${assignment.pieces.length} piece${assignment.pieces.length === 1 ? "" : "s"}; you returned ${ai.pieces.length}.`,
    });
    return issues;
  }

  assignment.pieces.forEach((brief, index) => {
    const piece = ai.pieces[index];
    const path = `pieces.${index}`;
    if (!piece) return;
    if (piece.movements.length < brief.movementCount.min || piece.movements.length > brief.movementCount.max) {
      issues.push({
        path: `${path}.movements`,
        message: `Use ${brief.movementCount.min}-${brief.movementCount.max} movements for this piece.`,
      });
    }
    const seen = new Set<string>();
    const seenPatterns = new Map<string, string>();
    for (const [movementIndex, item] of piece.movements.entries()) {
      const movement = movementById(item.id);
      if (!movement) {
        issues.push({ path: `${path}.movements.${movementIndex}.id`, message: `"${item.id}" is not a known movement.` });
        continue;
      }
      if (!movementEligible(movement, profile)) {
        issues.push({ path: `${path}.movements.${movementIndex}.id`, message: `${movement.name} needs equipment you do not own.` });
      }
      if (!brief.modalities.includes(movement.modality)) {
        issues.push({
          path: `${path}.movements.${movementIndex}.id`,
          message: `${movement.name} is ${movement.modality === "M" ? "monostructural" : movement.modality === "G" ? "gymnastics" : "weightlifting"}, but this piece only allows ${brief.modalities.join(" + ")}.`,
        });
      }
      if (!brief.allowSkill && brief.kind !== "skill" && isAdvancedSkill(movement)) {
        issues.push({
          path: `${path}.movements.${movementIndex}.id`,
          message: `${movement.name} is advanced skill work. Keep advanced skills in the skill piece.`,
        });
      }
      if (seen.has(item.id)) {
        issues.push({ path: `${path}.movements.${movementIndex}.id`, message: `Do not repeat ${movement.name} in one piece.` });
      }
      seen.add(item.id);
      const pattern = programmingPattern(movement);
      if (pattern !== "none" && pattern !== "locomotion" && pattern !== "core") {
        const previous = seenPatterns.get(pattern);
        if (previous) {
          issues.push({
            path: `${path}.movements.${movementIndex}.id`,
            message: `${movement.name} repeats the ${pattern} pattern already used by ${previous}. Pick a contrasting movement.`,
          });
        } else {
          seenPatterns.set(pattern, movement.name);
        }
      }
      if (brief.slots?.length && brief.kind !== "skill" && isFiller(movement)) {
        issues.push({
          path: `${path}.movements.${movementIndex}.id`,
          message: `${movement.name} does not belong in a scored piece. Pick a cyclical or loaded staple.`,
        });
      }
      const doseOptional =
        brief.scheme.type === "ladder" ||
        brief.scheme.type === "strength" ||
        brief.scheme.type === "max_load" ||
        brief.scheme.type === "max_reps" ||
        brief.scheme.type === "skill" ||
        (brief.scheme.type === "for_time" && Boolean(brief.scheme.repScheme?.length));
      if (!doseOptional) {
        if (!doseInRange(movement, item.dose, brief.scheme)) {
          const ranges = doseRangeFor(movement, brief.scheme).map((range) => `${range.unit} ${range.min}-${range.max}`).join(" or ");
          issues.push({
            path: `${path}.movements.${movementIndex}.dose`,
            message: `${movement.name} needs a dose within ${ranges} for this scheme.`,
          });
        }
      }
      if (brief.kind === "strength" && !movement.load && piece.movements.length === 1) {
        issues.push({
          path: `${path}.movements.${movementIndex}.id`,
          message: "A strength piece needs at least one loaded movement.",
        });
      }
      if (brief.kind === "skill" && movement.load) {
        issues.push({
          path: `${path}.movements.${movementIndex}.id`,
          message: "Skill practice should use bodyweight or light-skill movements, not loaded work.",
        });
      }
    }

    if (scoreTypeForScheme(brief.scheme) !== "none" && piece.movements.length === 0) {
      issues.push({ path: `${path}.movements`, message: "A scored piece needs at least one movement." });
    }
    if (brief.pinned?.length) {
      const returnedIds = piece.movements.map((item) => item.id);
      const pinnedIds = brief.pinned.map((item) => item.id);
      const actualOrder = returnedIds.filter((id) => pinnedIds.includes(id));
      const expectedOrder = pinnedIds.filter((id) => returnedIds.includes(id));
      if (actualOrder.join("|") !== expectedOrder.join("|")) {
        issues.push({
          path: `${path}.movements`,
          message: "Keep the locked movements in their current order.",
        });
      }
      for (const pin of brief.pinned) {
        const movement = movementById(pin.id);
        const name = movement?.name ?? pin.id;
        const found = piece.movements.find((item) => item.id === pin.id);
        if (!found) {
          issues.push({
            path: `${path}.movements`,
            message: `${name} is locked. Return it exactly as written.`,
          });
          continue;
        }
        if (!sameDose(found.dose, pin.dose)) {
          issues.push({
            path: `${path}.movements`,
            message: `${name} is locked at its current dose. Do not change its reps, calories, meters, or seconds.`,
          });
        }
      }
    }
    if (brief.slots?.length && piece.movements.length === brief.slots.length) {
      const remaining = brief.slots.map((slot, slotIndex) => ({ slot, slotIndex }));
      piece.movements.forEach((item, movementIndex) => {
        const movement = movementById(item.id);
        if (!movement) return;
        const preferred = remaining.findIndex((entry) => entry.slotIndex === movementIndex && slotMatches(movement, entry.slot, profile));
        const found = preferred >= 0 ? preferred : remaining.findIndex((entry) => slotMatches(movement, entry.slot, profile));
        if (found < 0) {
          const expected = brief.slots?.[movementIndex];
          issues.push({
            path: `${path}.movements.${movementIndex}.id`,
            message: expected
              ? `${movement.name} does not fit slot ${movementIndex + 1} (${slotLabel(expected)}).`
              : `${movement.name} does not fit any open slot in this piece.`,
          });
          return;
        }
        remaining.splice(found, 1);
      });
    }
  });

  return issues;
}

export function formatIssues(issues: ValidationIssue[]): string {
  return issues.map((issue) => `- ${issue.path}: ${issue.message}`).join("\n");
}

function sameDose(left: Dose, right: Dose): boolean {
  return (
    (left.reps ?? null) === (right.reps ?? null) &&
    (left.cal ?? null) === (right.cal ?? null) &&
    (left.meters ?? null) === (right.meters ?? null) &&
    (left.seconds ?? null) === (right.seconds ?? null) &&
    (left.eachSide ?? false) === (right.eachSide ?? false)
  );
}
