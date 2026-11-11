import type { EquipmentRow } from "./db";
import { saveDayEdits, type GeneratedPart, type GeneratedTrack } from "./db";
import {
  buildCooldown,
  buildPrep,
  buildWarmup,
  equipmentSummary,
  partCapSec,
  partScoreType,
  renderPieceBody,
  type ClassPlan,
  type PlannedPiece,
} from "./engine/class";
import { equipmentProfile, type InventoryItem } from "./engine/movements";
import { hashString } from "./engine/planner";
import { formatText } from "./engine/scheme";
import { draftToAssignment, draftToPlannedPieces, linesToBody, type DayDraft } from "./day-draft";

function seededRandom(seed: number) {
  let state = seed || 1;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}

function splitBlock(body: string): string[] {
  return body
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*-\s+/, "").trim())
    .filter(Boolean);
}

function itemsFor(items: EquipmentRow[]): InventoryItem[] {
  return items;
}

export function buildDraftPlan(input: { date: string; draft: DayDraft; items: EquipmentRow[] }) {
  const assignment = draftToAssignment(input.date, input.draft);
  const pieces: PlannedPiece[] = draftToPlannedPieces(input.draft);
  const items = itemsFor(input.items);
  const caps = equipmentProfile(items).caps;
  const random = seededRandom(
    hashString(
      `${input.date}:draft:${pieces.map((piece) => `${formatText(piece.scheme)}:${piece.movements.map((movement) => movement.id).join(",")}`).join("|")}`,
    ),
  );
  const warmup = input.draft.warmup.length
    ? linesToBody(input.draft.warmup)
    : buildWarmup(assignment, items, caps, random, pieces);
  const prep = input.draft.prep.length ? linesToBody(input.draft.prep) : buildPrep(assignment, items, caps, random, pieces);
  const cooldown = input.draft.cooldown.length
    ? linesToBody(input.draft.cooldown)
    : buildCooldown(assignment, items, caps, random);
  const plan: ClassPlan = {
    date: input.date,
    title: input.draft.title || "Garage workout",
    stimulus: input.draft.stimulus,
    focus: assignment.focus,
    format: pieces[0]?.scheme.type ?? "for_time",
    summary: equipmentSummary(pieces),
    warmup,
    warmupDurationMin: 10,
    prep,
    prepDurationMin: 7,
    cooldown,
    cooldownDurationMin: 5,
    pieces,
  };
  const parts: GeneratedPart[] = plan.pieces.map((piece, index) => {
    const cap = partCapSec(piece);
    return {
      id: input.draft.pieces[index]?.id,
      name: piece.name,
      kind: piece.kind,
      format: formatText(piece.scheme),
      details: renderPieceBody(piece),
      timeCapMin: cap ? cap / 60 : null,
      estimatedDurationMin: piece.estimatedDurationMin,
      scoreType: partScoreType(piece),
      repsPerRound: piece.scheme.type === "for_time" ? piece.scheme.rounds ?? null : null,
      scheme: piece.scheme,
      movements: piece.movements,
    };
  });
  const track: GeneratedTrack = {
    summary: plan.summary,
    warmup: plan.warmup,
    warmupDurationMin: plan.warmupDurationMin,
    prep: plan.prep,
    prepDurationMin: plan.prepDurationMin,
    cooldown: plan.cooldown,
    cooldownDurationMin: plan.cooldownDurationMin,
    parts,
  };
  return { plan, track, assignment, pieces };
}

export function generateDraftBlocks(input: { date: string; draft: DayDraft; items: EquipmentRow[] }) {
  const { plan } = buildDraftPlan({
    ...input,
    draft: { ...input.draft, warmup: [], prep: [], cooldown: [] },
  });
  return {
    warmup: splitBlock(plan.warmup),
    prep: splitBlock(plan.prep),
    cooldown: splitBlock(plan.cooldown),
  };
}

export function saveDraftDay(input: {
  date: string;
  draft: DayDraft;
  items: EquipmentRow[];
  confirmScores: boolean;
  focus?: string;
}) {
  const { plan, track } = buildDraftPlan(input);
  const result = saveDayEdits({
    date: input.date,
    title: plan.title,
    stimulus: plan.stimulus,
    source: "manual",
    sourceText: "",
    focus: input.focus && input.focus !== "rest" ? input.focus : "mixed",
    format: plan.format,
    program: "",
    status: "published",
    snapshot: JSON.stringify(input.items.filter((item) => item.owned).map((item) => ({ slug: item.slug, quantity: item.quantity }))),
    track,
    confirmScoreClear: input.confirmScores,
  });
  return { plan, clearedScores: result.clearedScores };
}
