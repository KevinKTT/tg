import { parseBoard } from "./board";
import { coachDose } from "./engine/roles";
import {
  doseValue,
  isAdvancedSkill,
  MOVEMENT_CATALOG,
  movementById,
  movementByName,
  type Dose,
  type MovementDose,
} from "./engine/movements";
import {
  hashString,
  shapeFromPieces,
  type DayAssignment,
  type LoadKind,
  type PieceBrief,
  type PieceKind,
} from "./engine/planner";
import { formatText, schemeFromLegacy, schemeMinutes, validateSchemeShape, type Scheme } from "./engine/scheme";

export type DraftPieceKind = PieceKind;

export type DraftPiece = {
  /** Existing workout_parts.id, when this piece already exists. */
  id?: number;
  kind: DraftPieceKind;
  name: string;
  scheme: Scheme;
  movements: MovementDose[];
  cue?: string;
  /** Set when a legacy text piece was converted into a guess. */
  converted?: boolean;
};

export type DayDraft = {
  title: string;
  stimulus: string;
  warmup: string[];
  prep: string[];
  cooldown: string[];
  pieces: DraftPiece[];
};

export type PartLike = {
  id: number;
  kind: string;
  name: string;
  format: string;
  body: string;
  timeCapSec?: number | null;
  scoreType?: string | null;
  scheme: Scheme | null;
  movements: MovementDose[] | null;
};

const HERO_KINDS = new Set<PieceKind>(["strength", "metcon", "skill"]);

export type SchemeChoice =
  | "for_time"
  | "rounds"
  | "amrap"
  | "emom"
  | "intervals"
  | "chipper"
  | "ladder"
  | "strength"
  | "max_load"
  | "max_reps"
  | "skill";

export const SCHEME_CHOICES: { id: SchemeChoice; label: string }[] = [
  { id: "for_time", label: "For Time" },
  { id: "rounds", label: "Rounds for Time" },
  { id: "amrap", label: "AMRAP" },
  { id: "emom", label: "EMOM" },
  { id: "intervals", label: "Intervals" },
  { id: "chipper", label: "Chipper" },
  { id: "ladder", label: "Ladder" },
  { id: "strength", label: "Strength" },
  { id: "max_load", label: "Max Load" },
  { id: "max_reps", label: "Max Reps" },
  { id: "skill", label: "Skill" },
];

export type SchemeField = {
  key: string;
  label: string;
  kind: "number" | "text" | "select";
  value: string | number | null;
  min?: number;
  placeholder?: string;
  options?: { value: string; label: string }[];
};

function previousMinutes(scheme: Scheme | undefined): number | null {
  if (!scheme) return null;
  if (scheme.type === "amrap" || scheme.type === "emom" || scheme.type === "max_reps" || scheme.type === "skill") {
    return scheme.minutes;
  }
  if (scheme.type === "for_time" || scheme.type === "chipper" || scheme.type === "ladder") return scheme.capMin ?? null;
  return null;
}

export function schemeChoiceFor(scheme: Scheme): SchemeChoice {
  switch (scheme.type) {
    case "for_time":
      return scheme.rounds ? "rounds" : "for_time";
    case "amrap":
    case "emom":
    case "intervals":
    case "chipper":
    case "ladder":
    case "strength":
    case "max_load":
    case "max_reps":
    case "skill":
      return scheme.type;
  }
}

export function schemeForType(choice: SchemeChoice, previous?: Scheme): Scheme {
  const minutes = previousMinutes(previous) ?? undefined;
  const cap = previous && (previous.type === "for_time" || previous.type === "chipper" || previous.type === "ladder") ? previous.capMin : undefined;
  switch (choice) {
    case "for_time":
      return { type: "for_time", ...(cap ? { capMin: cap } : {}) };
    case "rounds":
      return { type: "for_time", rounds: previous?.type === "for_time" && previous.rounds ? previous.rounds : 5, ...(cap ? { capMin: cap } : {}) };
    case "amrap":
      return { type: "amrap", minutes: minutes && minutes > 0 ? minutes : 12 };
    case "emom":
      return { type: "emom", minutes: minutes && minutes > 0 ? minutes : 10, everySec: 60 };
    case "intervals":
      return { type: "intervals", rounds: 4, workSec: 60, restSec: 60, task: "amrap" };
    case "chipper":
      return { type: "chipper", ...(cap ? { capMin: cap } : {}) };
    case "ladder":
      return { type: "ladder", reps: [21, 15, 9], ...(cap ? { capMin: cap } : {}) };
    case "strength":
      return { type: "strength", sets: 5, reps: "5", intent: "moderate" };
    case "max_load":
      return { type: "max_load", repMax: 3 };
    case "max_reps":
      return { type: "max_reps", minutes: minutes && minutes > 0 ? minutes : 6 };
    case "skill":
      return { type: "skill", minutes: minutes && minutes > 0 ? minutes : 10 };
  }
}

export function schemeFields(scheme: Scheme): SchemeField[] {
  switch (scheme.type) {
    case "for_time":
      return [
        { key: "rounds", label: "Rounds (optional)", kind: "number", value: scheme.rounds ?? null, min: 1 },
        { key: "capMin", label: "Time cap (min, optional)", kind: "number", value: scheme.capMin ?? null, min: 1 },
        { key: "repScheme", label: "Rep scheme (optional)", kind: "text", value: scheme.repScheme?.join("-") ?? "", placeholder: "21-15-9" },
      ];
    case "chipper":
      return [{ key: "capMin", label: "Time cap (min, optional)", kind: "number", value: scheme.capMin ?? null, min: 1 }];
    case "ladder":
      return [
        { key: "reps", label: "Rep ladder", kind: "text", value: scheme.reps.join("-"), placeholder: "21-15-9" },
        { key: "capMin", label: "Time cap (min, optional)", kind: "number", value: scheme.capMin ?? null, min: 1 },
      ];
    case "amrap":
      return [{ key: "minutes", label: "Minutes", kind: "number", value: scheme.minutes, min: 1 }];
    case "emom":
      return [
        { key: "minutes", label: "Minutes", kind: "number", value: scheme.minutes, min: 1 },
        { key: "everySec", label: "Every (sec)", kind: "number", value: scheme.everySec ?? 60, min: 10 },
      ];
    case "intervals":
      return [
        { key: "rounds", label: "Rounds", kind: "number", value: scheme.rounds, min: 1 },
        { key: "workSec", label: "Work (sec)", kind: "number", value: scheme.workSec, min: 1 },
        { key: "restSec", label: "Rest (sec)", kind: "number", value: scheme.restSec, min: 1 },
        {
          key: "task",
          label: "Task",
          kind: "select",
          value: scheme.task,
          options: [
            { value: "amrap", label: "AMRAP each round" },
            { value: "fixed", label: "Fixed work" },
          ],
        },
      ];
    case "strength":
      return [
        { key: "sets", label: "Sets", kind: "number", value: scheme.sets, min: 1 },
        { key: "reps", label: "Reps", kind: "text", value: scheme.reps, placeholder: "5" },
        {
          key: "intent",
          label: "Intent",
          kind: "select",
          value: scheme.intent,
          options: [
            { value: "moderate", label: "Moderate" },
            { value: "heavy", label: "Heavy" },
          ],
        },
      ];
    case "max_load":
      return [{ key: "repMax", label: "Rep max", kind: "number", value: scheme.repMax, min: 1 }];
    case "max_reps":
      return [{ key: "minutes", label: "Minutes", kind: "number", value: scheme.minutes, min: 1 }];
    case "skill":
      return [{ key: "minutes", label: "Minutes", kind: "number", value: scheme.minutes, min: 1 }];
  }
}

function parseRepList(raw: string): number[] | null {
  const values = raw
    .split(/[\s,/]+/)
    .flatMap((part) => part.split(/[-–—]/))
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  return values.length >= 2 ? values : null;
}

function positive(raw: string): number | null {
  const value = raw.trim() === "" ? null : Number(raw);
  return value != null && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

export function setSchemeField(scheme: Scheme, key: string, raw: string): Scheme {
  switch (scheme.type) {
    case "for_time":
      if (key === "rounds") return { ...scheme, rounds: positive(raw) ?? undefined };
      if (key === "capMin") return { ...scheme, capMin: positive(raw) ?? undefined };
      if (key === "repScheme") {
        const reps = parseRepList(raw);
        return { ...scheme, repScheme: reps ?? undefined };
      }
      return scheme;
    case "chipper":
      return key === "capMin" ? { ...scheme, capMin: positive(raw) ?? undefined } : scheme;
    case "ladder":
      if (key === "capMin") return { ...scheme, capMin: positive(raw) ?? undefined };
      if (key === "reps") {
        const reps = parseRepList(raw);
        return reps ? { ...scheme, reps } : scheme;
      }
      return scheme;
    case "amrap":
    case "max_reps":
    case "skill":
      return key === "minutes" ? { ...scheme, minutes: positive(raw) ?? scheme.minutes } : scheme;
    case "emom":
      if (key === "minutes") return { ...scheme, minutes: positive(raw) ?? scheme.minutes };
      if (key === "everySec") return { ...scheme, everySec: positive(raw) ?? scheme.everySec };
      return scheme;
    case "intervals":
      if (key === "rounds") return { ...scheme, rounds: positive(raw) ?? scheme.rounds };
      if (key === "workSec") return { ...scheme, workSec: positive(raw) ?? scheme.workSec };
      if (key === "restSec") return { ...scheme, restSec: positive(raw) ?? scheme.restSec };
      if (key === "task") return { ...scheme, task: raw === "fixed" ? "fixed" : "amrap" };
      return scheme;
    case "strength":
      if (key === "sets") return { ...scheme, sets: positive(raw) ?? scheme.sets };
      if (key === "reps") return raw.trim() ? { ...scheme, reps: raw.trim() } : scheme;
      if (key === "intent") return { ...scheme, intent: raw === "heavy" ? "heavy" : "moderate" };
      return scheme;
    case "max_load":
      return key === "repMax" ? { ...scheme, repMax: positive(raw) ?? scheme.repMax } : scheme;
  }
}

export function dosesOptional(scheme: Scheme): boolean {
  return (
    scheme.type === "ladder" ||
    scheme.type === "strength" ||
    scheme.type === "max_load" ||
    scheme.type === "max_reps" ||
    scheme.type === "skill" ||
    (scheme.type === "for_time" && Boolean(scheme.repScheme?.length))
  );
}

export function defaultDraftPiece(kind: DraftPieceKind = "metcon"): DraftPiece {
  if (kind === "strength") {
    return {
      kind: "strength",
      name: "Strength",
      scheme: { type: "strength", sets: 5, reps: "5", intent: "moderate" },
      movements: [{ id: "", dose: {} }],
    };
  }
  if (kind === "skill") {
    return {
      kind: "skill",
      name: "Skill",
      scheme: { type: "skill", minutes: 10 },
      movements: [{ id: "", dose: {} }],
    };
  }
  return {
    kind: "metcon",
    name: "Workout",
    scheme: { type: "amrap", minutes: 12 },
    movements: [{ id: "", dose: { reps: 10 } }],
  };
}

export function linesToBody(lines: string[]): string {
  return lines
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => (line.startsWith("- ") ? line : `- ${line}`))
    .join("\n");
}

export function bodyToLines(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*[-*•]\s+/, "").trim())
    .filter(Boolean);
}

export function literalMovementId(name: string): string {
  const slug = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `note-${slug || "movement"}`;
}

export function resolveMovementId(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return "";
  const known = movementById(trimmed) ?? movementByName(trimmed) ?? MOVEMENT_CATALOG.find((movement) => movement.name.toLowerCase() === trimmed.toLowerCase());
  if (known) return known.id;
  if (trimmed.startsWith("note-")) return trimmed;
  return literalMovementId(trimmed);
}

function doseFromText(reps: string): Dose | null {
  const text = reps.trim().toLowerCase();
  if (!text) return null;
  if (/^\d+\s*[-/]\s*\d+(?:\s*[-/]\s*\d+)+$/.test(text)) return null;
  if (/^\d+\s*[x×]\s*\d+$/.test(text)) return null;
  const each = /\/\s*side|each\s+side/.test(text);
  const match = text.match(/^(\d+(?:\.\d+)?)\s*(cal|cals|calories?|m|meters?|sec|secs|seconds?|min|mins|minutes?)?/);
  if (!match) return null;
  const amount = Number(match[1]);
  if (!Number.isFinite(amount) || amount <= 0) return null;
  const unit = match[2] ?? "";
  const base: Dose =
    /cal/.test(unit) ? { cal: amount } : /^(m|meters?)$/.test(unit) ? { meters: amount } : /min/.test(unit) ? { seconds: amount * 60 } : /sec/.test(unit) ? { seconds: amount } : { reps: amount };
  return each && base.reps != null ? { ...base, eachSide: true } : base;
}

function legacyMovements(body: string): MovementDose[] {
  const movements: MovementDose[] = [];
  for (const line of parseBoard(body)) {
    if (line.type !== "move") continue;
    const known = movementByName(line.name) ?? MOVEMENT_CATALOG.find((movement) => movement.name.toLowerCase() === line.name.toLowerCase());
    const id = known?.id ?? resolveMovementId(line.name);
    const dose = doseFromText(line.reps) ?? {};
    movements.push({ id, dose });
  }
  return movements;
}

function cueFromBody(body: string): string | undefined {
  const first = body
    .split(/\r?\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (!first || first.startsWith("- ")) return undefined;
  if (/^(?:alternate movements|rotate through the movements)\b/i.test(first)) return undefined;
  return first;
}

function convertedPiece(part: PartLike): DraftPiece {
  const kind = HERO_KINDS.has(part.kind as PieceKind) ? (part.kind as PieceKind) : "metcon";
  const scheme =
    part.scheme ??
    schemeFromLegacy({
      format: part.format,
      scoreType: part.scoreType ?? undefined,
      kind: part.kind,
      capMin: part.timeCapSec && part.timeCapSec > 0 ? part.timeCapSec / 60 : null,
    });
  const movements = part.movements?.length ? part.movements : legacyMovements(part.body);
  return {
    id: part.id,
    kind,
    name: part.name || defaultDraftPiece(kind).name,
    scheme,
    movements: movements.length ? movements : [{ id: "", dose: {} }],
    converted: true,
  };
}

export function draftFromDay(input: { title: string; stimulus: string; parts: PartLike[] }): DayDraft {
  const warmup = input.parts.find((part) => part.kind === "warmup");
  const prep = input.parts.find((part) => part.kind === "prep");
  const cooldown = input.parts.find((part) => part.kind === "cooldown");
  const pieces = input.parts
    .filter((part) => HERO_KINDS.has(part.kind as PieceKind))
    .map((part) => {
      const cue = cueFromBody(part.body);
      if (part.scheme && part.movements?.length) {
        return {
          id: part.id,
          kind: part.kind as PieceKind,
          name: part.name,
          scheme: part.scheme,
          movements: part.movements,
          ...(cue ? { cue } : {}),
        } satisfies DraftPiece;
      }
      return convertedPiece(part);
    });
  return {
    title: input.title,
    stimulus: input.stimulus,
    warmup: warmup ? bodyToLines(warmup.body) : [],
    prep: prep ? bodyToLines(prep.body) : [],
    cooldown: cooldown ? bodyToLines(cooldown.body) : [],
    pieces: pieces.length ? pieces : [defaultDraftPiece()],
  };
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function text(value: unknown, limit: number): string {
  return typeof value === "string" ? value.trim().slice(0, limit) : "";
}

function stringLines(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .flatMap((entry) => (typeof entry === "string" ? [entry.trim().slice(0, 300)] : []))
    .filter(Boolean)
    .slice(0, 60);
}

function normalizedDose(value: unknown, movementId: string, scheme: Scheme): Dose {
  const raw = record(value) ? value : {};
  const dose: Dose = {};
  for (const key of ["reps", "cal", "meters", "seconds"] as const) {
    const amount = raw[key];
    if (typeof amount === "number" && Number.isFinite(amount) && amount > 0) {
      dose[key] = Math.round(amount);
      break;
    }
  }
  if (typeof raw.eachSide === "boolean") dose.eachSide = raw.eachSide;
  if (Object.keys(dose).length === 0 && !dosesOptional(scheme)) {
    const movement = movementById(movementId);
    return movement ? coachDose(movement, scheme) : { reps: 10 };
  }
  return dose;
}

export function normalizeDraft(value: unknown): DayDraft | null {
  if (!record(value)) return null;
  if (!Array.isArray(value.pieces)) return null;
  const pieces: DraftPiece[] = [];
  for (const raw of value.pieces.slice(0, 8)) {
    if (!record(raw)) return null;
    const kind = raw.kind === "strength" || raw.kind === "metcon" || raw.kind === "skill" ? raw.kind : null;
    if (!kind) return null;
    const scheme = raw.scheme as Scheme;
    if (!record(scheme) || !validateSchemeShape(scheme)) return null;
    if (!Array.isArray(raw.movements)) return null;
    const movements: MovementDose[] = [];
    for (const entry of raw.movements.slice(0, 20)) {
      if (!record(entry) || typeof entry.id !== "string" || !entry.id.trim()) continue;
      const id = resolveMovementId(entry.id);
      movements.push({ id, dose: normalizedDose(entry.dose, id, scheme) });
    }
    if (movements.length === 0) return null;
    pieces.push({
      id: Number.isInteger(raw.id) && (raw.id as number) > 0 ? (raw.id as number) : undefined,
      kind,
      name: text(raw.name, 80) || defaultDraftPiece(kind).name,
      scheme,
      movements,
      ...(typeof raw.cue === "string" && raw.cue.trim() ? { cue: raw.cue.trim().slice(0, 120) } : {}),
    });
  }
  if (pieces.length === 0) return null;
  return {
    title: text(value.title, 120),
    stimulus: text(value.stimulus, 300),
    warmup: stringLines(value.warmup),
    prep: stringLines(value.prep),
    cooldown: stringLines(value.cooldown),
    pieces,
  };
}

export function draftToPlannedPieces(draft: DayDraft) {
  return draft.pieces.map((piece) => ({
    kind: piece.kind,
    name: piece.name || defaultDraftPiece(piece.kind).name,
    scheme: piece.scheme,
    movements: piece.movements.filter((movement) => movement.id),
    cue: piece.cue,
    estimatedDurationMin: schemeMinutes(piece.scheme),
  }));
}

function draftLoad(piece: DraftPiece): LoadKind {
  if (piece.kind === "skill") return "light";
  if (piece.kind === "strength") {
    return piece.scheme.type === "max_load" || (piece.scheme.type === "strength" && piece.scheme.intent === "heavy") ? "heavy" : "moderate";
  }
  return "moderate";
}

export function draftToAssignment(date: string, draft: DayDraft): DayAssignment {
  const pieces: PieceBrief[] = draft.pieces.map((piece) => {
    const defs = piece.movements.flatMap((item) => {
      const movement = movementById(item.id);
      return movement ? [movement] : [];
    });
    const pattern = defs.find((movement) => movement.pattern !== "none" && movement.pattern !== "locomotion")?.pattern ?? "squat";
    const modalities = [...new Set(defs.map((movement) => movement.modality))];
    const count = Math.max(1, piece.movements.filter((movement) => movement.id).length);
    return {
      kind: piece.kind,
      name: piece.name || defaultDraftPiece(piece.kind).name,
      scheme: piece.scheme,
      pattern,
      load: draftLoad(piece),
      modalities: modalities.length ? modalities : piece.kind === "skill" ? ["G"] : ["W", "G"],
      estimatedDurationMin: schemeMinutes(piece.scheme),
      movementCount: { min: count, max: count },
      allowSkill: defs.some(isAdvancedSkill),
    } satisfies PieceBrief;
  });
  return {
    date,
    focus: "mixed",
    shape: shapeFromPieces(pieces),
    domain: "medium",
    load: "moderate",
    pieces,
    brief: pieces
      .map(
        (piece) =>
          `${piece.kind.toUpperCase()}: ${formatText(piece.scheme)}. ${piece.movementCount.min}-${piece.movementCount.max} movements.`,
      )
      .join("\n"),
    seed: hashString(`${date}:draft:${draft.pieces.map((piece) => `${formatText(piece.scheme)}:${piece.movements.map((movement) => movement.id).join(",")}`).join("|")}`),
    avoidMovements: [],
    avoidDumbbell: false,
  };
}

export function doseLabel(dose: Dose): string {
  const value = doseValue(dose);
  if (!value) return "";
  const suffix = value.unit === "cal" ? " cal" : value.unit === "meters" ? " m" : value.unit === "seconds" ? " sec" : "";
  return `${value.value}${suffix}`;
}
