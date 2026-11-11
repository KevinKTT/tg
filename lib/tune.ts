import { validateSchemeShape, type Scheme } from "./engine/scheme";

/** One scored piece in a tune request. A null clock means "keep the current clock". */
export type TunePartEdit = {
  part: number;
  clock: Scheme | null;
  keepMovements: number[];
};

export type ClockFieldKey = "minutes" | "capMin" | "rounds";

export type ClockField = {
  key: ClockFieldKey;
  label: string;
  value: number | null;
  min: number;
};

/**
 * The numeric fields that actually clock a scheme. Format changes are not made
 * here: a different scheme goes through Rewrite or a full coach request.
 */
export function clockFields(scheme: Scheme): ClockField[] {
  switch (scheme.type) {
    case "amrap":
    case "emom":
    case "max_reps":
    case "skill":
      return [{ key: "minutes", label: "Minutes", value: scheme.minutes, min: 1 }];
    case "for_time":
    case "chipper":
    case "ladder":
      return [{ key: "capMin", label: "Time cap (min)", value: scheme.capMin ?? null, min: 1 }];
    case "intervals":
      return [{ key: "rounds", label: "Rounds", value: scheme.rounds, min: 1 }];
    default:
      return [];
  }
}

export function setClockField(scheme: Scheme, key: ClockFieldKey, value: number | null): Scheme {
  switch (scheme.type) {
    case "amrap":
    case "emom":
    case "max_reps":
    case "skill":
      if (key === "minutes") return { ...scheme, minutes: value && value > 0 ? Math.round(value) : scheme.minutes };
      return scheme;
    case "for_time":
    case "chipper":
    case "ladder":
      if (key === "capMin") return { ...scheme, capMin: value && value > 0 ? Math.round(value) : undefined };
      return scheme;
    case "intervals":
      if (key === "rounds") return { ...scheme, rounds: value && value > 0 ? Math.round(value) : scheme.rounds };
      return scheme;
    default:
      return scheme;
  }
}

export function parseTuneEdits(value: unknown): TunePartEdit[] | null {
  if (value == null) return [];
  if (!Array.isArray(value)) return null;
  const edits: TunePartEdit[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== "object") return null;
    const item = raw as Record<string, unknown>;
    const part = Number(item.part);
    if (!Number.isInteger(part) || part <= 0) return null;
    if (item.keepMovements != null && !Array.isArray(item.keepMovements)) return null;
    const keepMovements: number[] = [];
    for (const entry of (item.keepMovements ?? []) as unknown[]) {
      if (!Number.isInteger(entry) || (entry as number) < 0) return null;
      keepMovements.push(entry as number);
    }
    let clock: Scheme | null = null;
    if (item.clock != null) {
      if (typeof item.clock !== "object") return null;
      const candidate = item.clock as Scheme;
      if (!validateSchemeShape(candidate)) return null;
      clock = candidate;
    }
    edits.push({ part, clock, keepMovements: [...new Set(keepMovements)] });
  }
  return edits;
}
