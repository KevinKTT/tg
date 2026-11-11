import OpenAI from "openai";
import { isFormatError, modeOrder, resolveProvider, type JsonMode, type ProviderConfig } from "./ai-config";
import { FOCUSES, focusLabel } from "./athletes";
import { MOVEMENT_ALIASES } from "./catalog";
import {
  getDay,
  listAthletes,
  listEquipment,
  saveGeneratedDay,
  type DayView,
  type EquipmentRow,
  type PartView,
  type TrackView,
} from "./db";
import { env, loadEnv } from "./env";
import {
  aiWorkoutSchema,
  buildClassFromAi,
  buildFallbackClass,
  parseAiWorkout,
  partCapSec,
  partScoreType,
  renderPieceBody,
  type AiWorkout,
  type ClassPlan,
  type PlannedPiece,
} from "./engine/class";
import {
  doseInRange,
  doseText,
  doseValue,
  equipmentProfile,
  movementById,
  movementEligible,
  isAdvancedSkill,
  MOVEMENT_CATALOG,
  type Dose,
  type EquipmentProfile,
  type MovementDef,
  type MovementDose,
} from "./engine/movements";
import {
  assignmentPrompt,
  hashString,
  isFocus,
  planDay,
  shapeFromPieces,
  shortlistForPiece,
  withMetconScheme,
  type DayAssignment,
  type Focus,
  type PieceBrief,
  type SessionShape,
  type Shortlist,
} from "./engine/planner";
import { formatText, schemeMinutes, type Scheme } from "./engine/scheme";
import { coachDose, isFiller, programmingPattern } from "./engine/roles";
import { formatIssues, validateAiWorkout } from "./engine/validate";
import { auditPlan, betterPlan } from "./engine/quality";
import { chooseCandidate, type CandidateDecision } from "./decide";
import {
  defaultDraftPiece,
  type DayDraft,
  type DraftPiece,
  type DraftPieceKind,
} from "./day-draft";
import type { TunePartEdit } from "./tune";

const SYSTEM_PROMPT = `You are the head coach for a small garage CrossFit gym.
The assignment already chose the scheme and the slots. You choose the title, the stimulus, and one movement per slot.

Standards:
- Use only movement IDs from that slot. Return them in slot order. Never use equipment the athlete does not own.
- Prefer the first IDs in each slot. They are the classic choices, unless the candidate emphasis asks for a different valid choice. Do not pick a variation, trick, isometric, or accessory when a staple is listed.
- Fill a loaded slot, a gymnastics slot, and an engine slot with those staples when the assignment lists them.
- Keep every dose inside the range shown. A couplet or triplet round should take about a minute. An EMOM minute, or a 2-minute station, should finish with rest left. A chipper is one hard pass.
- Never stack two movements with the same pattern in one piece.
- Strength and skill pieces: the scheme owns the dose. Movement choice is what matters.
- Title: short and specific, like a whiteboard name. Do not name a scheme the assignment did not ask for.
- Stimulus: one line on effort and pacing. Never put a time estimate in it.
- Whiteboard style: the app renders the scheme, doses, loads, and scales. You provide only the title, stimulus, and movement choices.
Return one JSON object matching the schema. Do not add pieces or slots the assignment did not ask for.`;

function inventoryText(items: EquipmentRow[]) {
  const owned = items.filter((item) => item.owned);
  return owned
    .map((item) => {
      const load = item.loadValue != null ? ` ${item.loadValue} ${item.unit}` : "";
      const count = item.kind === "item" ? "" : ` x${item.quantity}`;
      return `- ${item.name}${load}${count} [${item.slug}]`;
    })
    .join("\n");
}

function memberLabel(member: { initials: string; name: string; sex: string }): string {
  return `${member.initials} (${member.name}, ${member.sex === "f" ? "female" : "male"})`;
}

function seededRandom(seed: number) {
  let state = seed || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function shortlistsFor(assignment: DayAssignment, items: EquipmentRow[], variant = 0): Shortlist[] {
  const profile = equipmentProfile(items);
  return assignment.pieces.map((piece, index) => {
    const random = seededRandom(hashString(`${assignment.seed}:${index}:${piece.name}:${variant}`));
    return shortlistForPiece(piece, profile, assignment.avoidMovements, random);
  });
}

function userPrompt(input: {
  assignment: DayAssignment;
  shortlists: Shortlist[];
  items: EquipmentRow[];
  members: { initials: string; name: string; sex: string }[];
}): string {
  const gear = inventoryText(input.items) || "- bodyweight only";
  const roster = input.members.length ? input.members.map(memberLabel).join("; ") : "no members added";
  const avoid = input.assignment.avoidMovements
    .map((id) => movementById(id)?.name ?? id)
    .join(", ");
  const avoidLine = avoid ? `\nAVOID THESE MOVEMENTS (the day is being rewritten): ${avoid}\n` : "";
  return `DATE: ${input.assignment.date}
ROSTER: ${roster}

OWNED EQUIPMENT (anything absent is forbidden):
${gear}
${avoidLine}
${assignmentPrompt(input.assignment, input.shortlists)}

Return:
{
  "title": "short, specific name",
  "stimulus": "one line on effort and pacing",
  "pieces": [
    { "movements": [{ "id": "movement-id", "reps": 10 }] }
  ]
}
Use reps, cal, meters, or seconds exactly as the shortlist lists for that movement. Set the other dose fields to null.`;
}

function client(config: ProviderConfig) {
  if (!config.apiKey) {
    throw new Error("Add AI_API_KEY to .env.local before generating. See the README for provider examples.");
  }
  return new OpenAI({
    apiKey: config.apiKey,
    baseURL: config.baseURL,
    // Candidates run in parallel. Keep one slow provider attempt from eating
    // the route budget: the engine fallback is always available.
    timeout: 75_000,
    maxRetries: 0,
  });
}

function extractJson(text: string): unknown {
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/);
  const raw = fenced ? fenced[1] : text;
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end < start) throw new Error("The model did not return JSON.");
  return JSON.parse(raw.slice(start, end + 1));
}

async function complete(
  messages: { role: "system" | "user"; content: string }[],
  config: ProviderConfig,
  mode: JsonMode,
  temperature: number,
  schema: Record<string, unknown> = aiWorkoutSchema(),
) {
  const params: OpenAI.Chat.ChatCompletionCreateParamsNonStreaming = {
    model: config.model,
    temperature,
    max_tokens: config.maxOutputTokens,
    messages,
  };
  if (config.reasoningEffort) params.reasoning_effort = config.reasoningEffort;
  if (mode === "schema") {
    params.response_format = { type: "json_schema", json_schema: { name: "Workout", schema } };
  } else if (mode === "object") {
    params.response_format = { type: "json_object" };
  }
  const response = await client(config).chat.completions.create(params);
  const content = response.choices[0]?.message?.content?.trim() || "";
  if (!content) throw new Error("The model returned an empty workout.");
  if (response.choices[0]?.finish_reason === "length") {
    throw new Error(
      `The workout exceeded the ${config.maxOutputTokens}-token response limit. Increase AI_MAX_OUTPUT_TOKENS or lower AI_REASONING_EFFORT.`,
    );
  }
  return content;
}

async function completeWithFallback(
  messages: { role: "system" | "user"; content: string }[],
  config: ProviderConfig,
  temperature = 0.6,
  schema?: Record<string, unknown>,
) {
  const modes = modeOrder(config.jsonMode);
  let lastError: unknown = new Error("Could not generate a workout.");
  for (const mode of modes) {
    try {
      return await complete(messages, config, mode, temperature, schema);
    } catch (error) {
      lastError = error;
      if (!isFormatError(error)) break;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function askForWorkout(input: {
  assignment: DayAssignment;
  shortlists: Shortlist[];
  items: EquipmentRow[];
  members: { initials: string; name: string; sex: string }[];
  temperature?: number;
  flavor?: string;
  attempts?: number;
}): Promise<AiWorkout> {
  const config = resolveProvider(env);
  const profile = equipmentProfile(input.items);
  const flavor = input.flavor ? `CANDIDATE EMPHASIS: ${input.flavor}\n\n` : "";
  const messages: { role: "system" | "user"; content: string }[] = [
    { role: "system", content: SYSTEM_PROMPT },
    { role: "user", content: `${flavor}${userPrompt(input)}` },
  ];
  const attempts = Math.max(1, input.attempts ?? 2);
  const temperature = input.temperature ?? 0.7;
  let lastIssues: string[] = [];
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    const content = await completeWithFallback(messages, config, attempt === 0 ? temperature : 0.2);
    const parsed = parseAiWorkout(extractJson(content));
    if (!parsed) {
      lastIssues = ["Return the required JSON object with title, stimulus, and pieces."];
    } else {
      const issues = validateAiWorkout({
        assignment: input.assignment,
        ai: parsed,
        profile,
      });
      if (!issues.length) return parsed;
      lastIssues = issues.map((issue) => `${issue.path}: ${issue.message}`);
    }
    if (attempt < attempts - 1) {
      messages.push({
        role: "user",
        content: `Fix these issues. Do not change the scheme or piece count. Return the full corrected JSON object.\n${lastIssues.map((issue) => `- ${issue}`).join("\n")}`,
      });
    }
  }
  throw new Error(lastIssues.length ? `The coach could not produce a valid workout: ${lastIssues.join("; ")}` : "The coach could not produce a valid workout.");
}

function fallbackPlan(
  assignment: DayAssignment,
  shortlists: Shortlist[],
  items: EquipmentRow[],
  variant = 0,
): ClassPlan {
  const random = seededRandom(assignment.seed + 17 + variant * 31);
  return buildFallbackClass({
    assignment,
    shortlists,
    items,
    caps: equipmentProfile(items).caps,
    random,
    variant,
  });
}

const VARIANTS = 4;
const DEFAULT_CANDIDATES = 4;

const CANDIDATE_FLAVORS = [
  "Make the classic choice: prefer the first IDs in each slot.",
  "Make the hardest valid choice: choose the most demanding movement and the top of its dose range in each slot, while keeping the session completable.",
  "Make the most varied choice: where a slot offers a different pattern or implement from the first ID, prefer it.",
  "Make the most coherent choice: choose the combination that best delivers the stated stimulus, even if it is not the first ID.",
];

function candidateCount(): number {
  const raw = env("AI_CANDIDATES").trim();
  const parsed = raw ? Number(raw) : Number.NaN;
  if (!Number.isFinite(parsed)) return DEFAULT_CANDIDATES;
  return Math.min(8, Math.max(1, Math.floor(parsed)));
}

function planFingerprint(plan: ClassPlan): string {
  return plan.pieces
    .map((piece) => piece.movements.map((item) => `${item.id}:${JSON.stringify(item.dose)}`).join(","))
    .join("|");
}

async function aiPlanFor(assignment: DayAssignment, items: EquipmentRow[], index: number): Promise<ClassPlan> {
  const ai = await askForWorkout({
    assignment,
    shortlists: shortlistsFor(assignment, items, index),
    items,
    members: listAthletes(),
    temperature: 0.7,
    flavor: CANDIDATE_FLAVORS[index % CANDIDATE_FLAVORS.length],
    attempts: 1,
  });
  return buildClassFromAi({
    assignment,
    ai,
    items,
    caps: equipmentProfile(items).caps,
    random: seededRandom(assignment.seed + 7 + index * 13),
  });
}

export type ComposedPlan = {
  plan: ClassPlan;
  decision?: CandidateDecision;
};

/**
 * Generate four interpretations of the same assignment, audit them, then let
 * Jev choose among the ones code cannot rule out. Difficulty cannot override
 * feasibility: a candidate with a hard audit issue never reaches the judge.
 */
async function composePlan(assignment: DayAssignment, items: EquipmentRow[]): Promise<ComposedPlan> {
  const count = candidateCount();
  const shortlists = shortlistsFor(assignment, items);
  const fallback = Array.from({ length: VARIANTS }, (_, variant) =>
    fallbackPlan(
      assignment,
      variant === 0 ? shortlists : shortlistsFor(assignment, items, variant),
      items,
      variant,
    ),
  );
  const bestFallback = fallback.reduce(betterPlan);

  const configured = Boolean(env("AI_API_KEY") || env("FIREWORKS_API_KEY"));
  const settled = await Promise.allSettled(
    Array.from({ length: count }, (_, index) => aiPlanFor(assignment, items, index)),
  );
  const aiCandidates = settled.flatMap((result, index) => {
    if (result.status === "fulfilled") return [{ plan: result.value, index }];
    if (configured) {
      const reason = result.reason instanceof Error ? result.reason.message : String(result.reason);
      console.warn(`[coach] candidate ${index + 1} failed: ${reason}`);
    }
    return [];
  });
  if (configured && aiCandidates.length === 0) {
    console.warn(`[coach] all ${count} AI candidates failed; using the engine's deterministic session.`);
  }

  const seen = new Set<string>();
  const unique = aiCandidates.filter(({ plan }) => {
    const fingerprint = planFingerprint(plan);
    if (seen.has(fingerprint)) return false;
    seen.add(fingerprint);
    return true;
  });
  const audited = unique.map(({ plan, index }) => ({ plan, index, audit: auditPlan(plan) }));
  const eligible = audited.filter((entry) => entry.audit.hard === 0);

  if (eligible.length === 0) {
    if (audited.length === 0) return { plan: bestFallback };
    console.warn("[coach] no AI candidate passed the hard audit; comparing the best against the engine fallback.");
    const bestAi = audited.map((entry) => entry.plan).reduce(betterPlan);
    return { plan: betterPlan(bestAi, bestFallback) };
  }
  if (eligible.length === 1) return { plan: eligible[0].plan };

  const decision = await chooseCandidate({ plans: eligible.map((entry) => entry.plan) });
  if (decision && eligible[decision.winner]) {
    return { plan: eligible[decision.winner].plan, decision };
  }
  const best = eligible.map((entry) => entry.plan).reduce(betterPlan);
  return { plan: best };
}

function savePlan(input: {
  assignment: DayAssignment;
  plan: ClassPlan;
  items: EquipmentRow[];
  decision?: CandidateDecision;
}) {
  const parts = input.plan.pieces.map((piece) => generatedPart(piece));
  const audit = auditPlan(input.plan);
  saveGeneratedDay({
    date: input.plan.date,
    title: input.plan.title,
    stimulus: input.plan.stimulus,
    source: "programmed",
    sourceText: "",
    focus: input.plan.focus,
    format: input.plan.format,
    program: JSON.stringify({
      pattern: input.assignment.pieces[0]?.pattern ?? "none",
      movements: [...new Set(input.plan.pieces.flatMap((piece) => piece.movements.map((item) => item.id)))],
      load: input.assignment.load,
      shape: input.assignment.shape,
      quality: {
        score: audit.score,
        hard: audit.hard,
        codes: [...new Set(audit.issues.map((issue) => issue.code))],
      },
      ...(input.decision ? { decision: input.decision } : {}),
    }),
    snapshot: JSON.stringify(input.items.filter((item) => item.owned).map((item) => ({ slug: item.slug, quantity: item.quantity }))),
    track: {
      summary: input.plan.summary,
      warmup: input.plan.warmup,
      warmupDurationMin: input.plan.warmupDurationMin,
      prep: input.plan.prep,
      prepDurationMin: input.plan.prepDurationMin,
      cooldown: input.plan.cooldown,
      cooldownDurationMin: input.plan.cooldownDurationMin,
      parts,
    },
  });
}

function generatedPart(piece: PlannedPiece) {
  return {
    name: piece.name,
    kind: piece.kind,
    format: formatText(piece.scheme),
    details: renderPieceBody(piece),
    timeCapMin: partCapSec(piece) ? (partCapSec(piece) as number) / 60 : null,
    estimatedDurationMin: piece.estimatedDurationMin,
    scoreType: partScoreType(piece),
    repsPerRound: piece.scheme.type === "for_time" ? piece.scheme.rounds ?? null : null,
    scheme: piece.scheme,
    movements: piece.movements,
  };
}

export function rewriteIntent(value: string): string | null {
  if (value === "clarify") return "clarify";
  return FOCUSES.some((item) => item.id === value && item.id !== "rest") ? value : null;
}

export function coachNote(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
}

export function rewriteTask(intent: string, note = ""): string {
  if (intent === "clarify") {
    const ask = coachNote(note);
    const request = parseCoachRequest(ask);
    if (request.kind === "rebuild" || request.kind === "prescribe") {
      return `Build the workout this note asks for.${ask ? `\n${ask}` : ""}`;
    }
    return `Change only what the note asks for. Keep every other piece and movement.${ask ? `\n${ask}` : ""}`;
  }
  return `Rewrite this session toward ${focusLabel(intent).toLowerCase()}. Keep the same scheme when it still fits. Change movements and doses when they cannot carry that bias.`;
}

export type PrescribedMovement = { id: string; dose: Dose };

export type CoachRequest =
  | { kind: "rebuild"; shape: SessionShape; scheme?: Scheme }
  | { kind: "prescribe"; scheme: Scheme; movements: PrescribedMovement[]; vest: boolean }
  | { kind: "unknown"; phrases: string[] }
  | { kind: "edit" };

function normalizeName(value: string): string {
  return value
    .toLowerCase()
    .replace(/-/g, " ")
    .replace(/\b(\w+)s\b/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function minutesIn(text: string): number {
  const before = text.match(/\b(\d+)\s*(?:min|mins|minute|minutes)\s+(?:amrap|emom|e2mom)\b/);
  if (before) return Number(before[1]);
  const after = text.match(/\b(?:amrap|emom|e2mom|every minute)\s+(\d+)\b/);
  if (after) return Number(after[1]);
  const plain = text.match(/(\d+)\s*(?:min|mins|minute|minutes)\b/);
  return plain ? Number(plain[1]) : 0;
}

function shapeFromNote(text: string): SessionShape | null {
  if (/strength\s+(?:piece\s+)?(?:and|then|\+|plus)\s+(?:a\s+)?(?:metcon|workout)|lift then|add a strength piece/.test(text)) return "strength_metcon";
  if (/\bheavy day\b|\bheavy workout\b|\bmake it heavy\b/.test(text)) return "heavy";
  if (/\bgymnastics\b|\bskill day\b|\bskill work\b/.test(text)) return "gymnastics";
  if (/\bcouplet\b|\b2 movements\b|\btwo movements\b/.test(text)) return "couplet";
  if (/\btriplet\b|\b3 movements\b|\bthree movements\b/.test(text)) return "triplet";
  if (/\b4 movements\b|\bfour movements\b/.test(text)) return "quad";
  if (/\bchipper\b|\b5 movements\b|\bfive movements\b/.test(text)) return "chipper";
  if (/\bladder\b|\b21\s*[-/]\s*15\s*[-/]\s*9\b/.test(text)) return "ladder";
  if (/\bemom\b|\be2mom\b|every minute/.test(text)) return "emom";
  if (/\bintervals?\b|\btabata\b/.test(text)) return "intervals";
  if (/\bfor time\b|\b\d+\s*rounds?\b/.test(text)) return "triplet";
  if (/\bamrap\b|as many rounds/.test(text)) return "triplet";
  return null;
}

function schemeFromNote(text: string, shape: SessionShape): Scheme | undefined {
  const minutes = minutesIn(text);
  const ladder = text.match(/(\d+)\s*[-/]\s*(\d+)\s*[-/]\s*(\d+)/);
  if (shape === "ladder" || ladder) {
    const reps = ladder ? [Number(ladder[1]), Number(ladder[2]), Number(ladder[3])] : [21, 15, 9];
    return { type: "ladder", reps, capMin: Math.max(12, minutes || 15) };
  }
  if (shape === "intervals") {
    const total = minutes || 12;
    const rounds = Math.max(2, Math.round((total * 60) / 120));
    return { type: "intervals", rounds, workSec: 60, restSec: 60, task: "amrap" };
  }
  if (shape === "emom") return { type: "emom", minutes: minutes || 15 };
  if (shape === "chipper") return minutes ? { type: "chipper", capMin: minutes } : undefined;
  const rounds = Number(text.match(/(\d+)\s*rounds?\b/)?.[1] ?? 0);
  if (/\bfor time\b/.test(text) || rounds > 0) {
    if (rounds > 0) return minutes ? { type: "for_time", rounds, capMin: minutes } : { type: "for_time", rounds };
    return minutes ? { type: "for_time", capMin: minutes } : { type: "for_time" };
  }
  if (/\bamrap\b|as many rounds/.test(text)) return { type: "amrap", minutes: minutes || 16 };
  return undefined;
}

const IMPLEMENT_WORDS = new Set(["barbell", "dumbbell", "kettlebell", "db", "kb"]);
const QUALIFIER_WORDS = new Set(["wall"]);
const DOSE_WORD = "calories|cals?|meters?|reps?|seconds?|secs?|minutes?|mins?";

function canonicalName(value: string): string {
  const fixed = value
    .toLowerCase()
    .replace(/dumb+ells?/g, "dumbbell")
    .replace(/kettlebel+s?/g, "kettlebell")
    .replace(/\bsnatches\b/g, "snatch");
  return normalizeName(fixed)
    .replace(/\bdumbbell\b/g, "db")
    .replace(/\bkettlebell\b/g, "kb")
    .replace(/\s+/g, " ")
    .trim();
}

function movementNamed(phrase: string): MovementDef | undefined {
  const needle = canonicalName(phrase);
  if (needle.length < 3) return undefined;
  const alias = MOVEMENT_ALIASES.find(([name]) => canonicalName(name) === needle);
  if (alias) {
    const aliased = movementById(alias[1]);
    if (aliased) return aliased;
  }
  const labels = (movement: MovementDef) => [canonicalName(movement.name), ...movement.aliases.map(canonicalName)];
  const exact = MOVEMENT_CATALOG.find((movement) => labels(movement).some((label) => label === needle));
  if (exact) return exact;
  const allowed = new Set([...IMPLEMENT_WORDS, ...QUALIFIER_WORDS]);
  const hits = MOVEMENT_CATALOG.filter((movement) =>
    labels(movement).some((label) => {
      if (label.length < 3 || !needle.includes(label)) return false;
      const leftover = needle.replace(label, " ").trim().split(" ").filter(Boolean);
      return leftover.every((word) => allowed.has(word));
    }),
  );
  const wantsBarbell = /\bbarbell\b/.test(needle);
  const wantsDumbbell = /\bdb\b/.test(needle);
  const wantsKettlebell = /\bkb\b/.test(needle);
  hits.sort((left, right) => {
    const score = (movement: MovementDef) => {
      let value = canonicalName(movement.name).length;
      if (wantsBarbell && movement.load === "barbell") value += 100;
      if (wantsDumbbell && movement.load === "dumbbell") value += 100;
      if (wantsKettlebell && movement.load === "kettlebell") value += 100;
      if (wantsBarbell && movement.load === "dumbbell") value -= 50;
      return value;
    };
    return score(right) - score(left);
  });
  return hits[0];
}

function prescriptionClock(text: string, schemeWord: "amrap" | "emom"): number | null {
  const unit = "(?:min|mins|minute|minutes)";
  const withUnit =
    text.match(new RegExp(`\\b(\\d+)\\s*${unit}\\s+${schemeWord}\\b`)) ??
    text.match(new RegExp(`\\b${schemeWord}\\s+(\\d+)\\s*${unit}\\b`));
  if (withUnit) return Number(withUnit[1]);
  const bare =
    text.match(new RegExp(`\\b${schemeWord}\\s+(\\d{1,2})\\b(?!\\s*(?:${DOSE_WORD})\\b)`)) ??
    text.match(new RegExp(`\\b(\\d{1,2})\\s+${schemeWord}\\b`));
  if (bare) return Number(bare[1]);
  const anyMinutes = text.match(/\b(\d+)\s*(?:min|mins|minute|minutes)\b/);
  return anyMinutes ? Number(anyMinutes[1]) : null;
}

function prescriptionScheme(text: string): Scheme {
  if (/\bfor time\b/.test(text)) {
    const rounds = Number(text.match(/(\d+)\s*rounds?\b/)?.[1] ?? 0);
    const minutes = prescriptionClock(text, "amrap");
    return rounds > 0 ? { type: "for_time", rounds, ...(minutes ? { capMin: minutes } : {}) } : { type: "for_time" };
  }
  if (/\bchipper\b/.test(text)) return { type: "chipper", capMin: prescriptionClock(text, "amrap") ?? 20 };
  if (/\bemom\b|\be2mom\b|every minute/.test(text)) {
    return { type: "emom", minutes: prescriptionClock(text, "emom") ?? 15 };
  }
  return { type: "amrap", minutes: prescriptionClock(text, "amrap") ?? 12 };
}

const DOSE_UNIT = `${DOSE_WORD}|m`;

function doseFromUnit(amount: number, unit: string | undefined): Dose {
  if (!unit || /rep/.test(unit)) return { reps: amount };
  if (/cal/.test(unit)) return { cal: amount };
  if (/min/.test(unit)) return { seconds: amount * 60 };
  if (/sec/.test(unit)) return { seconds: amount };
  return { meters: amount };
}

function clauseDose(body: string): { name: string; dose: Dose; explicit: boolean } | null {
  const withMinutes = body.match(/^(\d+)\s*(?:min|mins|minute|minutes)\s+(.+)$/);
  if (withMinutes) return peelTrailingUnit({ name: withMinutes[2], dose: { seconds: Number(withMinutes[1]) * 60 }, explicit: true });
  const withUnit = body.match(new RegExp(`^(\\d+)\\s*(${DOSE_UNIT})\\s+(.+)$`));
  if (withUnit) return peelTrailingUnit({ name: withUnit[3], dose: doseFromUnit(Number(withUnit[1]), withUnit[2]), explicit: true });
  const withCount = body.match(/^(\d+)\s+(.+)$/);
  if (withCount) return peelTrailingUnit({ name: withCount[2], dose: { reps: Number(withCount[1]) }, explicit: true });
  const trailing = body.match(new RegExp(`^(.+?)\\s+(?:for\\s+)?(\\d+)\\s*(${DOSE_UNIT})?$`));
  if (trailing) return peelTrailingUnit({ name: trailing[1], dose: doseFromUnit(Number(trailing[2]), trailing[3]), explicit: true });
  if (!body) return null;
  return { name: body, dose: { reps: 10 }, explicit: false };
}

function peelTrailingUnit(parsed: { name: string; dose: Dose; explicit: boolean }): { name: string; dose: Dose; explicit: boolean } {
  const match = parsed.name.match(new RegExp(`^(.*?)\\s+(${DOSE_WORD})$`));
  const name = match?.[1]?.trim() ?? "";
  if (!match || name.length < 3) return parsed;
  const amount = parsed.dose.reps ?? parsed.dose.cal ?? parsed.dose.meters ?? parsed.dose.seconds;
  if (amount == null) return parsed;
  return { name, dose: doseFromUnit(amount, match[2]), explicit: true };
}

function literalMovementId(name: string): string {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
  return `note-${slug || "movement"}`;
}

function explicitDose(movement: MovementDef, dose: Dose): Dose {
  if (movement.unilateral && dose.reps != null && dose.eachSide == null) return { ...dose, eachSide: false };
  return dose;
}

const FILLER = /^(?:please|make|the|workout|for|today|be|a|an|it|into|of|just|with|and|then|do|followed|by|plus|also|finish|finishing|finally|some)\b\s*/;

function prescriptionClauses(text: string): string[] {
  const stripped = text
    .replace(/\b\d+\s*(?:min|mins|minute|minutes)\s+(?:amrap|emom|e2mom)\b/g, " ")
    .replace(/\b(?:amrap|emom|e2mom)\s+\d+\s*(?:min|mins|minute|minutes)\b/g, " ")
    .replace(new RegExp(`\\b(?:amrap|emom|e2mom)\\s+\\d{1,2}\\b(?!\\s*(?:${DOSE_WORD})\\b)`, "g"), " ")
    .replace(/\b\d{1,2}\s+(?:amrap|emom|e2mom)\b/g, " ")
    .replace(/\b(?:amrap|emom|e2mom|every minute|for time|chipper|intervals?)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return stripped
    .split(/,|\.\s+(?=\d)|\bwith\s+(?:(?:a|an)\s+)?(?=\d)|\band\s+(?=\d)|\bthen\b|\bfollowed by\b|\bplus\b/)
    .map((raw) => {
      let body = raw.replace(/\s+/g, " ").trim().replace(/^[\s.,:;]+|[\s.,:;]+$/g, "");
      while (FILLER.test(body)) body = body.replace(FILLER, "");
      return body.trim();
    })
    .filter((body) => Boolean(body) && !/^\d+$/.test(body));
}

function isVestCue(body: string): boolean {
  return /^(?:weighted vest|weight vest|in a vest)$/.test(normalizeName(body));
}

function vestWorkout(text: string): boolean {
  return /\b(?:weighted vest|weight vest|in a vest)\b/.test(text);
}

function exactMovementName(name: string, movement: MovementDef): boolean {
  const needle = normalizeName(name);
  return needle === normalizeName(movement.name) || movement.aliases.some((alias) => normalizeName(alias) === needle);
}

/** Two or more named movements means the note is the workout, not a tweak. */
function parsePrescription(text: string): CoachRequest | null {
  const scheme = prescriptionScheme(text);
  const movements: PrescribedMovement[] = [];
  for (const body of prescriptionClauses(text)) {
    if (isVestCue(body)) continue;
    const parsed = clauseDose(body);
    if (!parsed) continue;
    const movement = movementNamed(parsed.name);
    if (!movement) {
      if (parsed.explicit) movements.push({ id: literalMovementId(parsed.name), dose: parsed.dose });
      continue;
    }
    if (!parsed.explicit && !exactMovementName(parsed.name, movement)) continue;
    movements.push({
      id: movement.id,
      dose: parsed.explicit ? explicitDose(movement, parsed.dose) : coachDose(movement, scheme),
    });
  }
  if (movements.length < 2) return null;
  return { kind: "prescribe", scheme, movements, vest: vestWorkout(text) };
}

/** A named workout replaces the day. Anything else is a change to one part. */
export function parseCoachRequest(note: string): CoachRequest {
  const text = coachNote(note).toLowerCase();
  if (!text) return { kind: "edit" };
  const prescription = parsePrescription(text);
  if (prescription) return prescription;
  const durationTweak = /\bmake the (?:amrap|emom|chipper|interval|intervals)\b|\b(?:shorten|lengthen) the\b/.test(text);
  const asksForNew = /\bmake it\b|\bi want\b|\bgive me\b|\bbuild\b/.test(text);
  if (durationTweak && !asksForNew) return { kind: "edit" };
  const shape = shapeFromNote(text);
  if (!shape) return { kind: "edit" };
  const scheme = schemeFromNote(text, shape);
  return scheme ? { kind: "rebuild", shape, scheme } : { kind: "rebuild", shape };
}

function ownedVersion(movement: MovementDef, profile: EquipmentProfile): MovementDef | null {
  if (movementEligible(movement, profile)) return movement;
  const stem = normalizeName(movement.name)
    .replace(/\b(dumbbell|barbell|kettlebell|db|kb)\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return (
    MOVEMENT_CATALOG.find((item) => {
      if (item.id === movement.id || !movementEligible(item, profile)) return false;
      const name = normalizeName(item.name)
        .replace(/\b(dumbbell|barbell|kettlebell|db|kb)\b/g, "")
        .replace(/\s+/g, " ")
        .trim();
      return name === stem;
    }) ?? null
  );
}

function replacement(date: string): { salt?: number; avoid: string[] } {
  const day = getDay(date);
  if (!day || day.status === "rest") return { avoid: [] };
  const avoid = [
    ...new Set(day.tracks.flatMap((track) => track.parts.flatMap((part) => part.movements?.map((item) => item.id) ?? []))),
  ];
  return { salt: Date.now(), avoid };
}

export async function generateDay(input: { date: string; focus?: string }) {
  loadEnv();
  const items = listEquipment();
  if (!items.some((item) => item.owned)) {
    throw new Error("Mark the equipment you own first. Workouts are built only from that list.");
  }
  const focus: Focus | undefined = isFocus(input.focus) ? input.focus : input.focus === "cardio" ? ("engine" as Focus) : undefined;
  const prior = replacement(input.date);
  const assignment = planDay({
    date: input.date,
    focus,
    profile: equipmentProfile(items),
    salt: prior.salt,
    avoid: prior.avoid,
  });
  const composed = await composePlan(assignment, items);
  savePlan({ assignment, plan: composed.plan, items, decision: composed.decision });
  return { title: composed.plan.title };
}

export async function rewriteDay(input: { date: string; intent: string; note?: string }) {
  loadEnv();
  const intent = rewriteIntent(input.intent);
  if (!intent) throw new Error("Pick clarify or a workout focus.");
  const note = coachNote(input.note);
  if (intent === "clarify" && !note) throw new Error("Tell the coach what to fix.");
  const day = getDay(input.date);
  const track = day?.tracks.find((item) => item.track === "day") ?? day?.tracks[0];
  if (!day || day.status === "rest" || !track) throw new Error("There is no workout to rewrite.");

  if (intent === "clarify") {
    return clarifyDay({ day, track, note });
  }

  return generateDay({ date: input.date, focus: intent });
}

function editedScheme(note: string, kind: string, scheme: Scheme): Scheme {
  const text = note.toLowerCase();
  if (kind === "strength" && /\bheavier\b|\bmake the lift heavy\b/.test(text) && scheme.type === "strength") {
    return { ...scheme, intent: "heavy", reps: "3" };
  }
  if (kind !== "metcon") return scheme;
  const minutes = minutesIn(text);
  if (/\bmake the amrap\b|\bthe amrap\b/.test(text) && minutes) return { type: "amrap", minutes };
  if (/\bmake the emom\b|\bthe emom\b/.test(text) && minutes) return { type: "emom", minutes };
  return scheme;
}

function pieceLoad(kind: string, scheme: Scheme, note: string): "heavy" | "moderate" | "light" {
  if (kind === "strength" && (/\bheavier\b|\bmake the lift heavy\b/i.test(note) || (scheme.type === "strength" && scheme.intent === "heavy") || scheme.type === "max_load")) {
    return "heavy";
  }
  if (kind === "skill") return "light";
  return "moderate";
}

async function clarifyDay(input: { day: DayView; track: TrackView; note: string }) {
  const items = listEquipment();
  if (!items.some((item) => item.owned)) {
    throw new Error("Mark the equipment you own first. Workouts are built only from that list.");
  }
  const profile = equipmentProfile(items);
  const request = parseCoachRequest(input.note);
  if (request.kind === "unknown") {
    throw new Error(`The coach doesn't know ${request.phrases.join(", ")}.`);
  }
  if (request.kind === "prescribe") {
    const resolved: PrescribedMovement[] = [];
    for (const item of request.movements) {
      const named = movementById(item.id);
      if (!named) {
        resolved.push(item);
        continue;
      }
      const owned = ownedVersion(named, profile) ?? named;
      const dose = owned.unilateral && item.dose.reps != null && item.dose.eachSide == null ? { ...item.dose, eachSide: false } : item.dose;
      resolved.push({ id: owned.id, dose });
    }
    const defs = resolved.flatMap((item) => {
      const movement = movementById(item.id);
      return movement ? [movement] : [];
    });
    const count = resolved.length;
    const shape: SessionShape = count >= 5 ? "chipper" : count === 4 ? "quad" : count === 3 ? "triplet" : "couplet";
    const modalities = [...new Set(defs.map((movement) => movement.modality))];
    const assignment: DayAssignment = {
      date: input.day.date,
      focus: "mixed",
      shape,
      domain: "medium",
      load: "moderate",
      pieces: [
        {
          kind: "metcon",
          name: "Workout",
          scheme: request.scheme,
          pattern: defs.find((movement) => movement.pattern !== "none" && movement.pattern !== "locomotion")?.pattern ?? "squat",
          load: "moderate",
          modalities: modalities.length ? modalities : ["W", "G"],
          estimatedDurationMin: schemeMinutes(request.scheme),
          movementCount: { min: count, max: count },
        },
      ],
      brief: `METCON: ${formatText(request.scheme)}. ${count} movements.`,
      seed: hashString(`${input.day.date}:${input.note}`),
      avoidMovements: [],
      avoidDumbbell: false,
    };
    const names = defs.map((movement) => movement.name);
    const plan = buildClassFromAi({
      assignment,
      ai: {
        title: names.slice(0, 2).join(" & ") || "Workout",
        stimulus: "Hard, but repeatable. Break the grind, not the pace.",
        pieces: [{ movements: resolved }],
      },
      items,
      caps: profile.caps,
      random: seededRandom(assignment.seed + 3),
    });
    if (request.vest) {
      for (const piece of plan.pieces) piece.cue = "Weight vest";
    }
    savePlan({ assignment, plan, items });
    return { title: plan.title };
  }
  if (request.kind === "rebuild") {
    const planned = planDay({
      date: input.day.date,
      shape: request.shape,
      profile,
      salt: hashString(`${input.day.date}:${input.note}`),
    });
    const assignment = request.scheme ? withMetconScheme(planned, request.scheme) : planned;
    const composed = await composePlan(assignment, items);
    savePlan({ assignment, plan: composed.plan, items, decision: composed.decision });
    return { title: composed.plan.title };
  }

  const structured = input.track.parts.filter((part) => part.scheme && part.movements?.length);
  if (structured.length === 0) {
    throw new Error("This workout was written before structured workouts. Generate it again, then clarify.");
  }

  const swap = input.note.match(/\b(?:swap|replace)\s+(?:the\s+)?(.+?)\s+(?:for|with)\s+(?:the\s+)?(.+)/i);
  const drop = input.note.match(/\b(?:drop|remove)\s+(?:the\s+)?([a-z0-9][a-z0-9 -]{1,40})/i);
  const swapTo = swap ? movementNamed(swap[2]) : undefined;
  const dropped = drop ? movementNamed(drop[1]) : undefined;
  const ownedSwap = swapTo && movementEligible(swapTo, profile) ? swapTo : undefined;

  const pieces = structured.map((part) => {
    const currentScheme = part.scheme!;
    const scheme = editedScheme(input.note, part.kind, currentScheme);
    const existing = part.movements!
      .map((item) => movementById(item.id))
      .filter((movement): movement is NonNullable<typeof movement> => Boolean(movement));
    const removed = dropped && existing.some((movement) => movement.id === dropped.id);
    const kept = removed ? existing.filter((movement) => movement.id !== dropped.id) : existing;
    const modalities = [...new Set([...(kept.length ? kept : existing).map((movement) => movement.modality), ...(ownedSwap ? [ownedSwap.modality] : [])])];
    const pattern = existing.find((movement) => movement.pattern !== "none")?.pattern ?? "none";
    const count = Math.max(1, (removed ? kept.length : part.movements!.length));
    return {
      kind: part.kind as "strength" | "metcon" | "skill",
      name: part.name,
      scheme,
      pattern,
      load: pieceLoad(part.kind, scheme, input.note),
      modalities: (modalities.length ? modalities : part.kind === "skill" ? ["G"] : ["W", "G"]) as ("W" | "G" | "M")[],
      estimatedDurationMin: schemeMinutes(scheme),
      movementCount: { min: count, max: count },
    };
  });

  const assignment: DayAssignment = {
    date: input.day.date,
    focus: (isFocus(input.day.focus) ? input.day.focus : "mixed") as Focus,
    shape: "couplet",
    domain: "medium",
    load: "moderate",
    pieces,
    brief: pieces.map((piece) => `${piece.kind}: ${formatText(piece.scheme)}`).join("\n"),
    seed: hashString(`${input.day.date}:clarify`),
    avoidMovements: [],
    avoidDumbbell: false,
  };
  const shortlists = pieces.map((piece, index) => {
    const existingIds = structured[index].movements!.map((item) => item.id).filter((id) => id !== dropped?.id);
    const available = shortlistForPiece(piece, profile, dropped ? [dropped.id] : [], seededRandom(assignment.seed + index));
    const existingMovements = existingIds.flatMap((id) => {
      const movement = movementById(id);
      return movement ? [movement] : [];
    });
    const pinned = ownedSwap && !existingMovements.some((movement) => movement.id === ownedSwap.id) ? [ownedSwap] : [];
    const movements = [...pinned, ...existingMovements, ...available.movements.filter((movement) => !existingMovements.some((item) => item.id === movement.id) && movement.id !== ownedSwap?.id)].slice(0, 18);
    const byId = new Map(available.byId);
    for (const movement of movements) byId.set(movement.id, movement);
    return { movements, byId } satisfies Shortlist;
  });

  const config = resolveProvider(env);
  const ask = [
    ownedSwap ? `Use ${ownedSwap.name} where the note asks for it.` : "",
    dropped ? `Leave out ${dropped.name}.` : "",
  ].filter(Boolean);
  const messages: { role: "system" | "user"; content: string }[] = [
    { role: "system", content: SYSTEM_PROMPT },
    {
      role: "user",
      content: `Apply this coach note to the existing workout. Change only what the note asks for. Keep every other piece and movement.\n\nNOTE: ${input.note}${ask.length ? `\n${ask.join("\n")}` : ""}\n\nCURRENT WORKOUT:\n${structured
        .map((part) => `${part.name}: ${part.format}\n${part.body}`)
        .join("\n\n")}\n\n${assignmentPrompt(assignment, shortlists)}`,
    },
  ];
  let lastError = "Could not clarify the workout.";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const content = await completeWithFallback(messages, config, attempt === 0 ? 0.4 : 0.2);
    const parsed = parseAiWorkout(extractJson(content));
    if (!parsed) {
      lastError = "The coach returned an incomplete workout.";
    } else {
      const issues = validateAiWorkout({ assignment, ai: parsed, profile });
      if (!issues.length) {
        const plan = buildClassFromAi({
          assignment,
          ai: parsed,
          items,
          caps: profile.caps,
          random: seededRandom(assignment.seed + 3),
        });
        savePlan({ assignment, plan, items });
        return { title: plan.title };
      }
      lastError = formatIssues(issues);
    }
    messages.push({ role: "user", content: `Fix these issues and return the full JSON object.\n${lastError}` });
  }
  throw new Error(lastError);
}

type TunablePart = PartView & { scheme: Scheme; movements: MovementDose[] };

type TuneState = {
  part: TunablePart;
  scheme: Scheme;
  pinned: MovementDose[];
  unlocked: MovementDose[];
  dropId: string | null;
  clockChanged: boolean;
};

const TUNE_KINDS = new Set(["strength", "metcon", "skill"]);

const TUNE_SYSTEM_PROMPT = `You are the head coach tuning an existing garage CrossFit workout.
The clock and the locked rows belong to the coach.

Standards:
- Return every locked movement exactly as written, at the same dose and in the same relative order. Never drop, reorder, or rescale a locked row.
- Replace only the unlocked rows. A replacement must use the same modality as the row it replaces.
- Do not duplicate a movement ID in one piece. Do not repeat a pattern a locked row already uses, unless the pattern is locomotion or core.
- Use only movement IDs listed for that piece. Never use equipment the athlete does not own.
- Return exactly the movement count shown. If the note says to remove a row, the count already accounts for it.
- Keep the scheme, piece count, and piece order. You do not choose the clock.
- Keep the title and stimulus unless the note explicitly asks for a new one.
- If the note names a movement to use, prefer it where the note asks.
- Stimulus: one line on effort and pacing. Never put a time estimate in it.
Return one JSON object matching the schema.`;

function tunableParts(track: TrackView): TunablePart[] {
  return track.parts.filter(
    (part) => TUNE_KINDS.has(part.kind) && part.scheme && part.movements && part.movements.length > 0,
  ) as TunablePart[];
}

function clockKey(scheme: Scheme): string {
  switch (scheme.type) {
    case "amrap":
      return `amrap:${scheme.minutes}`;
    case "emom":
      return `emom:${scheme.minutes}:${scheme.everySec ?? 60}`;
    case "for_time":
      return `for_time:${scheme.rounds ?? ""}:${(scheme.repScheme ?? []).join("-")}:${scheme.capMin ?? ""}`;
    case "intervals":
      return `intervals:${scheme.rounds}:${scheme.workSec}:${scheme.restSec}:${scheme.task}`;
    case "chipper":
      return `chipper:${scheme.capMin ?? ""}`;
    case "ladder":
      return `ladder:${scheme.reps.join("-")}:${scheme.capMin ?? ""}`;
    case "strength":
      return `strength:${scheme.sets}:${scheme.reps}:${scheme.intent}`;
    case "max_load":
      return `max_load:${scheme.repMax}`;
    case "max_reps":
      return `max_reps:${scheme.minutes}`;
    case "skill":
      return `skill:${scheme.minutes}`;
  }
}

function sameClock(left: Scheme, right: Scheme): boolean {
  return clockKey(left) === clockKey(right);
}

function schemeTakesOptionalDose(scheme: Scheme): boolean {
  return (
    scheme.type === "ladder" ||
    scheme.type === "strength" ||
    scheme.type === "max_load" ||
    scheme.type === "max_reps" ||
    scheme.type === "skill" ||
    (scheme.type === "for_time" && Boolean(scheme.repScheme?.length))
  );
}

/** A duration written in the note changes the clock, even when the clock is kept. */
function noteClockFor(scheme: Scheme, note: string): Scheme | null {
  if (scheme.type === "strength" || scheme.type === "max_load") return null;
  const minutes = minutesIn(note);
  if (!minutes || minutes <= 0) return null;
  switch (scheme.type) {
    case "amrap":
    case "emom":
    case "max_reps":
    case "skill":
      return { ...scheme, minutes };
    case "for_time":
    case "chipper":
    case "ladder":
      return { ...scheme, capMin: minutes };
    case "intervals": {
      const windowSec = Math.max(1, scheme.workSec + scheme.restSec);
      return { ...scheme, rounds: Math.max(2, Math.round((minutes * 60) / windowSec)) };
    }
  }
}

function tuneClockFromNote(kind: string, scheme: Scheme, note: string): Scheme | null {
  const named = namedFormat(note);
  if (named && named !== scheme.type) return null;
  const edited = editedScheme(note, kind, scheme);
  if (edited.type === scheme.type && !sameClock(edited, scheme)) return edited;
  return noteClockFor(scheme, note);
}

type NamedFormat = "amrap" | "emom" | "chipper" | "intervals" | "ladder" | "for_time";

function namedFormat(note: string): NamedFormat | null {
  if (/\bamrap\b|as many rounds/i.test(note)) return "amrap";
  if (/\be2?mom\b|every minute/i.test(note)) return "emom";
  if (/\bchipper\b/i.test(note)) return "chipper";
  if (/\bintervals?\b|tabata/i.test(note)) return "intervals";
  if (/\bladder\b/i.test(note)) return "ladder";
  if (/\bfor time\b/i.test(note)) return "for_time";
  return null;
}

function ropeMovement(movement: MovementDef): boolean {
  return movement.equipment.includes("jump_rope") || /under|jump-rope/i.test(movement.id);
}

function sameMovementFamily(left: MovementDef, right: MovementDef): boolean {
  if (left.id === right.id) return true;
  if (ropeMovement(left) && ropeMovement(right)) return true;
  return canonicalName(left.name) === canonicalName(right.name);
}

function movementFromPhrase(phrase: string): MovementDef | undefined {
  const direct = movementNamed(phrase);
  if (direct) return direct;
  if (/\bjump\s*rope|\brope\b/i.test(phrase)) {
    return MOVEMENT_CATALOG.find((movement) => movement.id === "double-under") ?? MOVEMENT_CATALOG.find(ropeMovement);
  }
  return undefined;
}

/** Read the one swap or drop the note asks for. The note still goes to the model. */
function tuneChangeSource(note: string): { source?: MovementDef; target?: MovementDef; drop?: MovementDef } {
  const swap = note.match(/\b(?:swap|replace)\s+(?:the\s+)?(.+?)\s+(?:for|with)\s+(?:the\s+)?(.+)/i);
  if (swap) return { source: movementFromPhrase(swap[1]), target: movementFromPhrase(swap[2]) };
  const instead = note.match(/\b(?:use|do)\s+(?:the\s+)?(.+?)\s+instead\s+of\s+(?:the\s+)?(.+)/i);
  if (instead) return { source: movementFromPhrase(instead[2]), target: movementFromPhrase(instead[1]) };
  const change = note.match(/\b(?:change|switch)\s+(?:the\s+)?(.+?)\s+(?:to|into)\s+(?:the\s+)?(.+)/i);
  if (change) return { source: movementFromPhrase(change[1]), target: movementFromPhrase(change[2]) };
  const drop = note.match(/\b(?:drop|remove)\s+(?:the\s+)?([a-z0-9][a-z0-9 -]{1,40})/i);
  if (drop) return { drop: movementFromPhrase(drop[1]) };
  return {};
}

function movementMatches(item: MovementDose, target: MovementDef): boolean {
  const movement = movementById(item.id);
  return movement ? sameMovementFamily(movement, target) : item.id === target.id;
}

/** Same modality, no pattern already pinned by a locked row, and nothing filler. */
function tuneReplacementCandidates(input: {
  original: MovementDef;
  kind: string;
  pinned: MovementDef[];
  profile: EquipmentProfile;
}): MovementDef[] {
  const pinnedIds = new Set(input.pinned.map((movement) => movement.id));
  const pinnedPatterns = new Set(
    input.pinned
      .map((movement) => programmingPattern(movement))
      .filter((pattern) => pattern !== "none" && pattern !== "locomotion" && pattern !== "core"),
  );
  const patternOk = (movement: MovementDef) => {
    const pattern = programmingPattern(movement);
    return pattern === "none" || pattern === "locomotion" || pattern === "core" || !pinnedPatterns.has(pattern);
  };
  return MOVEMENT_CATALOG.filter(
    (movement) =>
      movement.id !== input.original.id &&
      movement.modality === input.original.modality &&
      movementEligible(movement, input.profile) &&
      !pinnedIds.has(movement.id) &&
      !isFiller(movement) &&
      (input.kind !== "strength" || movement.load != null) &&
      (input.kind !== "skill" || movement.load == null) &&
      (input.kind === "skill" || !isAdvancedSkill(movement)) &&
      patternOk(movement),
  )
    .sort((left, right) => {
      const leftSame = left.pattern === input.original.pattern ? 0 : 1;
      const rightSame = right.pattern === input.original.pattern ? 0 : 1;
      if (leftSame !== rightSame) return leftSame - rightSame;
      return left.name.length - right.name.length;
    })
    .slice(0, 6);
}

function tuneShape(pieces: PieceBrief[]): SessionShape {
  return shapeFromPieces(pieces);
}

function buildTuneAssignment(input: { date: string; day: DayView; states: TuneState[]; note: string }): DayAssignment {
  const pieces: PieceBrief[] = input.states.map((state) => {
    const defs = state.part.movements.flatMap((item) => {
      const movement = movementById(item.id);
      return movement ? [movement] : [];
    });
    const pattern = defs.find((movement) => movement.pattern !== "none" && movement.pattern !== "locomotion")?.pattern ?? "squat";
    const modalities = [...new Set(defs.map((movement) => movement.modality))];
    const currentCount = state.part.movements.length;
    const targetCount = Math.max(1, currentCount - (state.dropId ? 1 : 0));
    return {
      kind: state.part.kind as "strength" | "metcon" | "skill",
      name: state.part.name || "Workout",
      scheme: state.scheme,
      pattern,
      load: pieceLoad(state.part.kind, state.scheme, input.note),
      modalities: modalities.length ? modalities : state.part.kind === "skill" ? ["G"] : ["W", "G"],
      estimatedDurationMin: schemeMinutes(state.scheme),
      movementCount: { min: targetCount, max: targetCount },
      allowSkill: defs.some(isAdvancedSkill),
      pinned: state.pinned,
    } satisfies PieceBrief;
  });
  return {
    date: input.date,
    focus: (isFocus(input.day.focus) ? input.day.focus : "mixed") as Focus,
    shape: tuneShape(pieces),
    domain: "medium",
    load: "moderate",
    pieces,
    brief: pieces
      .map(
        (piece) =>
          `${piece.kind.toUpperCase()}: ${formatText(piece.scheme)}. ${piece.movementCount.min}-${piece.movementCount.max} movements. Locked: ${
            piece.pinned?.map((item) => movementById(item.id)?.name ?? item.id).join(", ") || "none"
          }.`,
      )
      .join("\n"),
    seed: hashString(`${input.date}:tune:${input.note}:${pieces.map((piece) => formatText(piece.scheme)).join("|")}`),
    avoidMovements: [],
    avoidDumbbell: false,
  };
}

function tuneShortlists(input: {
  states: TuneState[];
  assignment: DayAssignment;
  profile: EquipmentProfile;
  preferred: Map<number, MovementDef[]>;
}): Shortlist[] {
  return input.states.map((state, index) => {
    const piece = input.assignment.pieces[index];
    const pinnedDefs = state.pinned.flatMap((item) => {
      const movement = movementById(item.id);
      return movement ? [movement] : [];
    });
    const candidates: MovementDef[] = [];
    for (const item of state.unlocked) {
      const original = movementById(item.id);
      if (!original) continue;
      candidates.push(
        ...tuneReplacementCandidates({
          original,
          kind: state.part.kind,
          pinned: pinnedDefs,
          profile: input.profile,
        }),
      );
    }
    const base = shortlistForPiece(piece, input.profile, [], seededRandom(input.assignment.seed + index));
    const pinnedPatterns = new Set(
      pinnedDefs
        .map((movement) => programmingPattern(movement))
        .filter((pattern) => pattern !== "none" && pattern !== "locomotion" && pattern !== "core"),
    );
    const patternOk = (movement: MovementDef) => {
      const pattern = programmingPattern(movement);
      return pattern === "none" || pattern === "locomotion" || pattern === "core" || !pinnedPatterns.has(pattern);
    };
    const alwaysAllowed = new Set([
      ...pinnedDefs.map((movement) => movement.id),
      ...(input.preferred.get(state.part.id) ?? []).map((movement) => movement.id),
    ]);
    const seen = new Set<string>();
    const movements: MovementDef[] = [];
    for (const movement of [
      ...(input.preferred.get(state.part.id) ?? []),
      ...pinnedDefs,
      ...candidates,
      ...base.movements,
    ]) {
      if (seen.has(movement.id) || movement.id === state.dropId) continue;
      if (!alwaysAllowed.has(movement.id) && !patternOk(movement)) continue;
      seen.add(movement.id);
      movements.push(movement);
    }
    return {
      movements: movements.slice(0, 24),
      byId: new Map(movements.map((movement) => [movement.id, movement])),
    };
  });
}

/**
 * Tune an existing workout in place. Locked rows and doses are hard
 * constraints. A clock-only change skips the model entirely.
 */
export async function tuneDay(input: { date: string; note: string; parts: TunePartEdit[] }) {
  loadEnv();
  const day = getDay(input.date);
  if (!day || day.status === "rest") throw new Error("There is no workout to tune.");
  const track = day.tracks.find((item) => item.track === "day") ?? day.tracks[0];
  if (!track) throw new Error("There is no workout to tune.");
  const note = coachNote(input.note);
  const structured = tunableParts(track);
  if (structured.length === 0) {
    if (!note) throw new Error("Regenerate this workout before tuning it.");
    return clarifyDay({ day, track, note });
  }

  const request = parseCoachRequest(note);
  let requestedClock: { partId: number; scheme: Scheme } | null = null;
  if (request.kind === "prescribe") {
    return clarifyDay({ day, track, note });
  }
  if (request.kind === "rebuild") {
    const metcons = structured.filter((part) => part.kind === "metcon");
    // "Make it a 20 min AMRAP" is a clock edit when the workout is already an
    // AMRAP. A different format, a movement count, or extra structure rebuilds.
    const structural =
      /\b(couplet|triplet|quad|4 movements|four movements|5 movements|five movements|strength then|strength piece|add a strength|heavy day|gymnastics day|skill day)\b/i.test(
        note,
      );
    if (request.scheme && !structural && metcons.length === 1 && metcons[0].scheme.type === request.scheme.type) {
      requestedClock = { partId: metcons[0].id, scheme: request.scheme };
    } else {
      return clarifyDay({ day, track, note });
    }
  } else {
    const named = namedFormat(note);
    if (named) {
      const metcons = structured.filter((part) => part.kind === "metcon");
      if (metcons.length > 0 && !metcons.some((part) => part.scheme.type === named)) {
        return clarifyDay({ day, track, note });
      }
    }
  }

  const items = listEquipment();
  if (!items.some((item) => item.owned)) {
    throw new Error("Mark the equipment you own first. Workouts are built only from that list.");
  }
  const profile = equipmentProfile(items);
  const edits = new Map<number, TunePartEdit>();
  for (const edit of input.parts) {
    if (!structured.some((part) => part.id === edit.part)) throw new Error("That part is not tunable.");
    edits.set(edit.part, edit);
  }

  const change = tuneChangeSource(note);
  if (change.target && !movementEligible(change.target, profile)) {
    throw new Error(
      `${change.target.name} needs equipment you do not own. Mark it owned or choose a different movement.`,
    );
  }
  let swapPieceId: number | null = null;
  let swapTarget: MovementDef | null = null;
  let dropPieceId: number | null = null;
  let dropId: string | null = null;

  if (change.source) {
    const target = change.source;
    const owner = structured.find((part) => part.movements.some((item) => movementMatches(item, target)));
    if (owner) {
      const index = owner.movements.findIndex((item) => movementMatches(item, target));
      const edit = edits.get(owner.id);
      const kept = edit ? new Set(edit.keepMovements) : new Set(owner.movements.map((_, itemIndex) => itemIndex));
      if (kept.has(index)) {
        throw new Error(`The note asks to change ${target.name}, but that row is kept. Unlock it first.`);
      }
      swapPieceId = owner.id;
      swapTarget = change.target ?? null;
    }
  }

  if (change.drop) {
    const target = change.drop;
    const owner = structured.find((part) => part.movements.some((item) => movementMatches(item, target)));
    if (owner) {
      const index = owner.movements.findIndex((item) => movementMatches(item, target));
      const edit = edits.get(owner.id);
      const kept = edit ? new Set(edit.keepMovements) : new Set(owner.movements.map((_, itemIndex) => itemIndex));
      if (kept.has(index)) {
        throw new Error(`The note asks to remove ${target.name}, but that row is kept. Unlock it first.`);
      }
      dropPieceId = owner.id;
      dropId = owner.movements[index]?.id ?? target.id;
    }
  }

  const states: TuneState[] = structured.map((part) => {
    const edit = edits.get(part.id);
    const keep = new Set<number>(
      (edit ? edit.keepMovements : part.movements.map((_, index) => index)).filter(
        (index) => Number.isInteger(index) && index >= 0 && index < part.movements.length,
      ),
    );
    if (edit && keep.size !== edit.keepMovements.length) {
      throw new Error("A kept row does not match the current workout. Refresh and try again.");
    }
    const pinned = part.movements.filter((_, index) => keep.has(index));
    const unlocked = part.movements.filter((_, index) => !keep.has(index));
    for (const item of pinned) {
      const movement = movementById(item.id);
      if (!movement) throw new Error(`The kept movement ${item.id} is not in the catalog.`);
      if (!movementEligible(movement, profile)) {
        throw new Error(
          `Keeping ${movement.name} needs equipment you no longer own. Unlock that row or mark the gear owned first.`,
        );
      }
    }
    const explicit = edit?.clock ?? (requestedClock?.partId === part.id ? requestedClock.scheme : null);
    const noted = explicit ? null : tuneClockFromNote(part.kind, part.scheme, note);
    const scheme = explicit ?? noted ?? part.scheme;
    if (scheme.type !== part.scheme.type) {
      throw new Error("Changing the format is not available in Tune. Use Rewrite or describe the whole workout.");
    }
    if (!sameClock(scheme, part.scheme)) {
      for (const item of pinned) {
        const movement = movementById(item.id);
        if (!movement) throw new Error(`The kept movement ${item.id} is not in the catalog.`);
        if (!doseValue(item.dose) || schemeTakesOptionalDose(scheme)) continue;
        if (!doseInRange(movement, item.dose, scheme)) {
          throw new Error(
            `Keeping ${movement.name} at ${doseText(movement, item.dose)} does not fit ${formatText(scheme)}. Unlock that row or pick a different clock.`,
          );
        }
      }
    }
    return {
      part,
      scheme,
      pinned,
      unlocked,
      dropId: dropPieceId === part.id ? dropId : null,
      clockChanged: !sameClock(scheme, part.scheme),
    };
  });

  const anyUnlocked = states.some((state) => state.unlocked.length > 0);
  const anyClock = states.some((state) => state.clockChanged);
  if (!anyUnlocked && !anyClock) {
    throw new Error("Everything is kept. Unlock the clock or the rows you want changed.");
  }

  const assignment = buildTuneAssignment({ date: input.date, day, states, note });
  if (swapTarget && swapPieceId) {
    const index = states.findIndex((state) => state.part.id === swapPieceId);
    if (index >= 0) {
      const piece = assignment.pieces[index];
      if (!piece.modalities.includes(swapTarget.modality)) {
        piece.modalities = [...piece.modalities, swapTarget.modality];
      }
    }
  }

  if (!anyUnlocked) {
    const plan = buildClassFromAi({
      assignment,
      ai: {
        title: day.title,
        stimulus: day.stimulus,
        pieces: states.map((state) => ({ movements: state.part.movements })),
      },
      items,
      caps: profile.caps,
      random: seededRandom(assignment.seed + 3),
    });
    savePlan({ assignment, plan, items });
    return { title: plan.title };
  }

  const preferred = new Map<number, MovementDef[]>();
  if (swapTarget && movementEligible(swapTarget, profile)) {
    const ids = swapPieceId ? [swapPieceId] : states.filter((state) => state.unlocked.length > 0).map((state) => state.part.id);
    for (const id of ids) preferred.set(id, [...(preferred.get(id) ?? []), swapTarget]);
  }
  const shortlists = tuneShortlists({ states, assignment, profile, preferred });

  const lockedLines = states
    .map((state, index) => {
      const rows =
        state.pinned
          .map((item) => {
            const movement = movementById(item.id);
            return `  - ${movement ? `${doseText(movement, item.dose)} ${movement.name}` : item.id} (locked)`;
          })
          .join("\n") || "  - none";
      return `PIECE ${index + 1} — ${state.part.name}: ${formatText(state.scheme)}\n${rows}`;
    })
    .join("\n\n");
  const noteLines = [
    `Tune this existing workout.`,
    "",
    `NOTE: ${note || "No note. Replace only the unlocked rows with a sound coaching choice."}`,
    "",
    `LOCKED ROWS (return them exactly, in this order):`,
    lockedLines,
    dropId ? `\nREMOVE: leave out ${movementById(dropId)?.name ?? dropId}.` : "",
    "",
    `CURRENT WORKOUT:`,
    track.parts.map((part) => `${part.name}: ${part.format}\n${part.body}`).join("\n\n"),
    "",
    assignmentPrompt(assignment, shortlists),
    "",
    `Return exactly this JSON shape and no other keys:`,
    `{`,
    `  "title": "short, specific name",`,
    `  "stimulus": "one line on effort and pacing",`,
    `  "pieces": [`,
    `    { "movements": [{ "id": "movement-id", "reps": 10, "cal": null, "meters": null, "seconds": null, "eachSide": null }] }`,
    `  ]`,
    `}`,
    `Use reps, cal, meters, or seconds exactly as the shortlist lists for that movement. Set the other dose fields to null.`,
  ]
    .filter((line) => line !== "")
    .join("\n");

  const config = resolveProvider(env);
  const messages: { role: "system" | "user"; content: string }[] = [
    { role: "system", content: TUNE_SYSTEM_PROMPT },
    { role: "user", content: noteLines },
  ];
  const keepMeta = !/\b(?:title|call it|name it|rename)\b/i.test(note);
  let lastError = "Could not tune the workout.";
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const content = await completeWithFallback(messages, config, attempt === 0 ? 0.4 : 0.2);
    const parsed = parseAiWorkout(extractJson(content));
    if (!parsed) {
      lastError = "The coach returned an incomplete workout.";
    } else {
      if (keepMeta) {
        parsed.title = day.title;
        parsed.stimulus = day.stimulus;
      }
      const issues = validateAiWorkout({ assignment, ai: parsed, profile });
      if (!issues.length) {
        const plan = buildClassFromAi({
          assignment,
          ai: parsed,
          items,
          caps: profile.caps,
          random: seededRandom(assignment.seed + 3),
        });
        savePlan({ assignment, plan, items });
        return { title: plan.title };
      }
      lastError = formatIssues(issues);
    }
    messages.push({ role: "user", content: `Fix these issues and return the full JSON object.\n${lastError}` });
  }
  throw new Error(lastError);
}

type RawImportSection = {
  kind: "warmup" | "prep" | "strength" | "skill" | "metcon" | "cooldown";
  rest: string;
  lines: string[];
};

const IMPORT_HEADING =
  /^(warm[\s-]*up|warmup|prep|workout prep|specific warm[\s-]*up|activation|strength|lifting|weightlifting|oly|olympic|skill|gymnastics|practice|workout|metcon|conditioning|wod|main|cool[\s-]*down|cooldown)\b\s*[:—–-]?\s*(.*)$/i;

function cleanImportLine(line: string): string {
  return line.replace(/^\s*[-*•]\s+/, "").replace(/\s+/g, " ").trim();
}

function importSectionFor(line: string): { kind: RawImportSection["kind"]; rest: string } | null {
  const match = line.match(IMPORT_HEADING);
  if (!match) return null;
  const key = match[1].toLowerCase().replace(/[\s-]+/g, "");
  const kind: RawImportSection["kind"] = key.startsWith("warm")
    ? "warmup"
    : key.startsWith("cool")
      ? "cooldown"
      : key === "prep" || key === "workoutprep" || key === "specificwarmup" || key === "activation"
        ? "prep"
        : key === "strength" || key === "lifting" || key === "weightlifting" || key === "oly" || key === "olympic"
          ? "strength"
          : key === "skill" || key === "gymnastics" || key === "practice"
            ? "skill"
            : "metcon";
  return { kind, rest: match[2].trim() };
}

function importRepList(text: string): number[] | null {
  const match = text.match(/(\d+(?:\s*[-/]\s*\d+){1,5})/);
  if (!match) return null;
  const reps = match[1]
    .split(/[-/]/)
    .map((part) => Number(part.trim()))
    .filter((value) => Number.isInteger(value) && value > 0);
  return reps.length >= 2 ? reps : null;
}

function importEverySeconds(text: string): number {
  const colon = text.match(/\bevery\s+(\d+):(\d{2})/i);
  if (colon) return Number(colon[1]) * 60 + Number(colon[2]);
  const minutes = text.match(/\bevery\s+(\d+)\s*(?:min|mins|minute|minutes)\b/i);
  if (minutes) return Number(minutes[1]) * 60;
  const seconds = text.match(/\bevery\s+(\d+)\s*(?:sec|secs|seconds?)\b/i);
  if (seconds) return Number(seconds[1]);
  return 60;
}

function importScheme(text: string, kind: RawImportSection["kind"]): Scheme | null {
  const lower = text.toLowerCase().trim();
  if (!lower) return null;
  const clock = lower.match(/(\d+):(\d{2})/);
  const clockMinutes = clock ? Math.max(1, Math.round(Number(clock[1]) + Number(clock[2]) / 60)) : 0;
  const every = /\bevery\b/i.test(lower);
  const total = lower.match(/\bfor\s+(\d+)\b/);
  const minutes = minutesIn(lower) || (every ? (total ? Number(total[1]) : 0) : clockMinutes);
  const reps = importRepList(lower);
  const cap = minutes > 0 && /\bcap\b/i.test(lower) ? minutes : undefined;

  if (/\bamrap\b|as many rounds/i.test(lower)) {
    return { type: "amrap", minutes: minutes > 0 ? minutes : 12 };
  }
  if (/\be2?mom\b|every minute/i.test(lower)) {
    return { type: "emom", minutes: minutes > 0 ? minutes : 10, everySec: importEverySeconds(lower) };
  }
  if (/\bchipper\b/i.test(lower)) {
    return { type: "chipper", ...(minutes > 0 ? { capMin: minutes } : {}) };
  }
  if (/\bladders?\b/i.test(lower)) {
    return { type: "ladder", reps: reps ?? [21, 15, 9], ...(minutes > 0 ? { capMin: minutes } : {}) };
  }
  if (
    /\bintervals?\b|tabata/i.test(lower) ||
    /\b\d+\s*(?:sec|secs|seconds?)\s+on\b.*\b(?:sec|secs|seconds?)\s+off\b/i.test(lower) ||
    /\b\d+\s*[x×]\s*\d+:\d{2}\b/i.test(lower)
  ) {
    if (/\btabata\b/i.test(lower)) {
      return { type: "intervals", rounds: 8, workSec: 20, restSec: 10, task: "amrap" };
    }
    const workColon = lower.match(/(\d+):(\d{2})\s*(?:on|work)/i);
    const restColon = lower.match(/(\d+):(\d{2})\s*(?:off|rest)/i);
    const work = lower.match(/(\d+)\s*(?:sec|secs|seconds?)\s+(?:on|work)/i);
    const rest = lower.match(/(\d+)\s*(?:sec|secs|seconds?)\s+(?:off|rest)/i);
    const rounds = lower.match(/(\d+)\s*(?:rounds?|[x×])/i);
    return {
      type: "intervals",
      rounds: rounds ? Math.max(2, Number(rounds[1])) : 4,
      workSec: workColon ? Number(workColon[1]) * 60 + Number(workColon[2]) : work ? Math.max(1, Number(work[1])) : 60,
      restSec: restColon ? Number(restColon[1]) * 60 + Number(restColon[2]) : rest ? Math.max(1, Number(rest[1])) : 60,
      task: /\bamrap\b|max\s+reps/i.test(lower) ? "amrap" : "fixed",
    };
  }
  if (reps && (/\bfor time\b/i.test(lower) || kind === "metcon")) {
    return { type: "for_time", repScheme: reps, ...(cap ? { capMin: cap } : {}) };
  }
  const rounds = lower.match(/\b(\d+)\s*rounds?\b/i);
  if (/\bfor time\b/i.test(lower) || rounds) {
    return {
      type: "for_time",
      ...(rounds ? { rounds: Number(rounds[1]) } : {}),
      ...(cap ? { capMin: cap } : {}),
    };
  }
  const strength = lower.match(/\b(\d+)\s*[x×]\s*(\d+)\b/i);
  if (strength || (kind === "strength" && /\bstrength\b|\blift/i.test(lower))) {
    return {
      type: "strength",
      sets: strength ? Number(strength[1]) : 5,
      reps: strength ? strength[2] : "5",
      intent: /\bheavy\b|\bmax\b/i.test(lower) ? "heavy" : "moderate",
    };
  }
  const maxLoad = lower.match(/\b(?:build to a heavy|heavy|best)\s+(\d+)\b/i) ?? lower.match(/\b(\d+)\s?rm\b/i);
  if (maxLoad || /\bmax(?:imum)?\s+load\b/i.test(lower)) {
    return { type: "max_load", repMax: maxLoad ? Number(maxLoad[1]) : 3 };
  }
  if (/\bmax(?:imum)?\s+reps?\b/i.test(lower)) {
    return { type: "max_reps", minutes: minutes > 0 ? minutes : 6 };
  }
  if (/\bskill\b|\bpractice\b/i.test(lower)) {
    return { type: "skill", minutes: minutes > 0 ? minutes : 10 };
  }
  if (kind === "strength") return { type: "strength", sets: 5, reps: "5", intent: "moderate" };
  if (kind === "skill") return { type: "skill", minutes: minutes > 0 ? minutes : 10 };
  if (minutes > 0) return { type: "for_time", capMin: minutes };
  return null;
}

function defaultImportScheme(kind: RawImportSection["kind"]): Scheme {
  if (kind === "strength") return { type: "strength", sets: 5, reps: "5", intent: "moderate" };
  if (kind === "skill") return { type: "skill", minutes: 10 };
  return { type: "for_time" };
}

function importPieceName(kind: DraftPieceKind): string {
  if (kind === "strength") return "Strength";
  if (kind === "skill") return "Skill";
  return "Workout";
}

function importMovementLines(lines: string[], scheme: Scheme, warnings: string[]): MovementDose[] {
  const filtered = lines
    .map((line) => line.replace(/^(?:minute|min|station|round)\s+\d+\s*[:.)-]\s*/i, ""))
    .filter(
      (line) =>
        line.trim().length > 0 &&
        !/^(?:rest|note|cap|score|then|transition)\b/i.test(line) &&
        !/^\d+\s*:\s*\d+/.test(line),
    );
  const clauses = prescriptionClauses(filtered.join(", ").toLowerCase());
  const movements: MovementDose[] = [];
  for (const clause of clauses) {
    if (isVestCue(clause)) continue;
    const parsed = clauseDose(clause);
    if (!parsed) continue;
    const movement = movementNamed(parsed.name);
    if (!movement) {
      if (parsed.explicit) {
        movements.push({ id: literalMovementId(parsed.name), dose: parsed.dose });
      } else {
        warnings.push(`Could not match "${clause}" to a movement.`);
      }
      continue;
    }
    const dose = schemeTakesOptionalDose(scheme)
      ? {}
      : parsed.explicit
        ? explicitDose(movement, parsed.dose)
        : coachDose(movement, scheme);
    movements.push({ id: movement.id, dose });
  }
  return movements;
}

function importSchemeOnlyLine(line: string, kind: RawImportSection["kind"]): boolean {
  if (!importScheme(line, kind)) return false;
  const remainder = line
    .replace(
      /\b(?:amrap|emom|e2?mom|for time|chipper|ladder|intervals?|tabata|rounds?|strength|skill|max(?:imum)?\s+(?:load|reps)|build to a heavy|every minute|every|for|on|off|work|rest)\b/gi,
      " ",
    )
    .replace(/\b\d+\s*(?:min|mins|minutes?|sec|secs|seconds?|rounds?)\b/gi, " ")
    .replace(/\b\d+:\d{2}\b/g, " ")
    .replace(/\b\d+\s*[x×]\s*\d+\b/g, " ")
    .replace(/\b\d+(?:\s*[-/]\s*\d+)+\b/g, " ")
    .replace(/\b\d+\b/g, " ")
    .replace(/[^\w]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return remainder.length === 0;
}

function importSectionPiece(section: RawImportSection, warnings: string[]): DraftPiece | null {
  if (section.kind === "warmup" || section.kind === "prep" || section.kind === "cooldown") return null;
  const lines = section.lines.map(cleanImportLine).filter(Boolean);
  if (!lines.length && !section.rest) return null;
  let scheme = importScheme(section.rest, section.kind);
  if (!scheme && lines.length) {
    const first = lines[0];
    const looksLikeDose = /^\d+(?:\.\d+)?\s*(?:cal|cals|calories?|reps?|m|meters?|sec|secs|seconds?|min|mins|minutes?)\b/i.test(
      first,
    );
    if (!looksLikeDose) scheme = importScheme(first, section.kind);
  }
  if (!scheme) {
    const schemeLine = lines.find(
      (line) =>
        importScheme(line, section.kind) &&
        !/^\d+(?:\.\d+)?\s*(?:cal|cals|calories?|reps?|m|meters?|sec|secs|seconds?|min|mins|minutes?)\b/i.test(line),
    );
    if (schemeLine) scheme = importScheme(schemeLine, section.kind);
  }
  if (section.kind === "strength") {
    const line = lines.find((entry) => /\b\d+\s*[x×]\s*\d+\b/i.test(entry) || /\bbuild to a heavy\s+\d+\b/i.test(entry));
    const sets = line?.match(/\b(\d+)\s*[x×]\s*(\d+)\b/i);
    if (sets) {
      scheme = {
        type: "strength",
        sets: Number(sets[1]),
        reps: sets[2],
        intent: scheme?.type === "strength" ? scheme.intent : "moderate",
      };
    } else {
      const max = line?.match(/\bbuild to a heavy\s+(\d+)\b/i);
      if (max) scheme = { type: "max_load", repMax: Number(max[1]) };
    }
  }
  if (!scheme) {
    scheme = defaultImportScheme(section.kind);
    warnings.push(`No scheme found for the ${section.kind} piece; using ${formatText(scheme)}.`);
  }
  const cleaned = lines
    .filter((line) => !importSchemeOnlyLine(line, section.kind))
    .map((line) =>
      line
        .replace(/^\s*\d+\s*[x×]\s*\d+\s+/i, "")
        .replace(/\s+\d+\s*[x×]\s*\d+\s*$/i, "")
        .replace(/^build to a heavy\s+\d+\s+/i, "")
        .replace(/^\s*\d+(?:\s*[-/]\s*\d+)+\s+/, (match) =>
          (scheme?.type === "for_time" && scheme.repScheme?.length) || scheme?.type === "ladder" ? "" : match,
        ),
    );
  const movements = importMovementLines(cleaned, scheme, warnings);
  if (!movements.length) {
    warnings.push(`The ${section.kind} piece had no recognizable movements.`);
    return null;
  }
  return {
    kind: section.kind,
    name: importPieceName(section.kind),
    scheme,
    movements,
    ...(vestWorkout(`${section.rest} ${lines.join(" ")}`) ? { cue: "Weight vest" } : {}),
  };
}

function importBlock(lines: string[]): string[] {
  return lines.map(cleanImportLine).filter(Boolean);
}

function draftFromImportSections(
  sections: RawImportSection[],
  warnings: string[],
  title: string,
  stimulus = "",
): DayDraft {
  const warmup = sections.find((section) => section.kind === "warmup");
  const prep = sections.find((section) => section.kind === "prep");
  const cooldown = sections.find((section) => section.kind === "cooldown");
  const pieces = sections
    .map((section) => importSectionPiece(section, warnings))
    .filter((piece): piece is DraftPiece => Boolean(piece));
  if (!pieces.length) {
    warnings.push("No scored workout found. Add a piece or check the paste.");
    pieces.push(defaultDraftPiece());
  }
  return {
    title,
    stimulus,
    warmup: warmup ? importBlock(warmup.lines) : [],
    prep: prep ? importBlock(prep.lines) : [],
    cooldown: cooldown ? importBlock(cooldown.lines) : [],
    pieces,
  };
}

export function parseWorkoutText(text: string): { draft: DayDraft; warnings: string[] } {
  const lines = text
    .split(/\r?\n/)
    .map(cleanImportLine)
    .filter(Boolean);
  if (!lines.length) throw new Error("Paste a workout first.");
  const warnings: string[] = [];
  const sections: RawImportSection[] = [];
  let current: RawImportSection | null = null;
  for (const line of lines) {
    const heading = importSectionFor(line);
    if (heading) {
      current = { kind: heading.kind, rest: heading.rest, lines: heading.rest ? [heading.rest] : [] };
      sections.push(current);
      continue;
    }
    if (!current) {
      current = { kind: "metcon", rest: "", lines: [] };
      sections.push(current);
    }
    current.lines.push(line);
  }
  return { draft: draftFromImportSections(sections, warnings, "Pasted workout"), warnings };
}

const BEAUTIFY_PROMPT = `You are a formatter, not a coach. Reproduce the pasted workout exactly and split it into sections.
- Copy every movement, dose, load, and scheme exactly. Do not add, remove, or change anything.
- Do not invent a scheme. If no scheme is written, return an empty string for scheme.
- Put warm-up lines in warmup, preparation or activation lines in prep, and cool-down lines in cooldown.
- Each scored section is a piece with kind strength, metcon, or skill. Keep its movement lines in order under "lines".
- Keep notes and cues as lines in the relevant section.
- Use the pasted title if there is one; otherwise leave title empty.
Return exactly this JSON shape and no other keys:
{"title":"","stimulus":"","warmup":["line"],"prep":["line"],"pieces":[{"kind":"metcon","name":"","scheme":"AMRAP 12","lines":["10 cal row"]}],"cooldown":["line"]}`;

function beautifySchema(): Record<string, unknown> {
  const lines = { type: "array", items: { type: "string" }, maxItems: 80 };
  return {
    type: "object",
    additionalProperties: false,
    required: ["title", "stimulus", "warmup", "prep", "pieces", "cooldown"],
    properties: {
      title: { type: "string" },
      stimulus: { type: "string" },
      warmup: lines,
      prep: lines,
      cooldown: lines,
      pieces: {
        type: "array",
        maxItems: 8,
        items: {
          type: "object",
          additionalProperties: false,
          required: ["kind", "name", "scheme", "lines"],
          properties: {
            kind: { type: "string", enum: ["strength", "metcon", "skill"] },
            name: { type: "string" },
            scheme: { type: "string" },
            lines,
          },
        },
      },
    },
  };
}

type BeautifiedWorkout = {
  title: string;
  stimulus: string;
  warmup: string[];
  prep: string[];
  cooldown: string[];
  pieces: { kind: RawImportSection["kind"]; name: string; scheme: string; lines: string[] }[];
};

function importStringList(value: unknown): string[] {
  const raw = typeof value === "string" ? value.split(/\r?\n/) : Array.isArray(value) ? value : [];
  return raw
    .flatMap((entry) => (typeof entry === "string" ? [cleanImportLine(entry)] : []))
    .filter(Boolean)
    .slice(0, 80);
}

function parseBeautified(value: unknown): BeautifiedWorkout | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (!Array.isArray(raw.pieces)) return null;
  const pieces: BeautifiedWorkout["pieces"] = [];
  for (const entry of raw.pieces) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const rawKind = typeof row.kind === "string" ? row.kind.toLowerCase() : "";
    const kind =
      rawKind === "strength" || rawKind === "lift"
        ? "strength"
        : rawKind === "skill" || rawKind === "gymnastics"
          ? "skill"
          : rawKind === "metcon" || rawKind === "workout" || rawKind === "conditioning"
            ? "metcon"
            : null;
    if (!kind) continue;
    const lines = importStringList(row.lines);
    const movementLines = importStringList(row.movements);
    pieces.push({
      kind,
      name: typeof row.name === "string" ? row.name.trim().slice(0, 80) : "",
      scheme: typeof row.scheme === "string" ? row.scheme.trim().slice(0, 120) : "",
      lines: lines.length ? lines : movementLines,
    });
  }
  return {
    title: typeof raw.title === "string" ? raw.title.trim().slice(0, 120) : "",
    stimulus: typeof raw.stimulus === "string" ? raw.stimulus.trim().slice(0, 300) : "",
    warmup: importStringList(raw.warmup),
    prep: importStringList(raw.prep),
    cooldown: importStringList(raw.cooldown),
    pieces,
  };
}

export async function beautifyWorkoutText(text: string): Promise<{ draft: DayDraft; warnings: string[] }> {
  loadEnv();
  const config = resolveProvider(env);
  const content = await completeWithFallback(
    [
      { role: "system", content: BEAUTIFY_PROMPT },
      { role: "user", content: `PASTED TEXT:\n${text.slice(0, 20_000)}` },
    ],
    config,
    0.1,
    beautifySchema(),
  );
  const parsed = parseBeautified(extractJson(content));
  if (!parsed) throw new Error("The formatter returned an incomplete workout.");
  const warnings: string[] = [];
  const pieces: DraftPiece[] = [];
  parsed.pieces.forEach((row) => {
    const piece = importSectionPiece({ kind: row.kind, rest: row.scheme, lines: row.lines }, warnings);
    if (piece) pieces.push({ ...piece, name: row.name || piece.name });
  });
  if (!pieces.length) throw new Error("The formatter found no workout.");
  return {
    draft: {
      title: parsed.title || "Pasted workout",
      stimulus: parsed.stimulus,
      warmup: parsed.warmup,
      prep: parsed.prep,
      cooldown: parsed.cooldown,
      pieces,
    },
    warnings,
  };
}
