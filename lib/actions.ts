"use server";

import { revalidatePath } from "next/cache";
import type { Sex } from "./athletes";
import { isISODate } from "./dates";
import {
  addAthlete,
  addEquipment,
  addMovement,
  athleteHasData,
  deleteAthlete,
  deletePr,
  deleteScore,
  getDay,
  saveManualDay,
  setOwned,
  setQuantity,
  updateAthlete,
  updateDayMeta,
  updatePart,
} from "./db";
import { removeDayData, setRestDay } from "./day-actions";
import { savePrRecord, saveScoreRecord } from "./records";

function refresh() {
  revalidatePath("/", "layout");
}

function text(formData: FormData, key: string) {
  return String(formData.get(key) ?? "").trim();
}

function number(formData: FormData, key: string) {
  const value = Number(formData.get(key));
  return Number.isFinite(value) ? value : NaN;
}

function sex(formData: FormData): Sex {
  return text(formData, "sex") === "f" ? "f" : "m";
}

export async function createAthlete(formData: FormData) {
  const name = text(formData, "name");
  if (!name) return;
  addAthlete({ name, initials: text(formData, "initials"), sex: sex(formData), color: text(formData, "color") });
  refresh();
}

export async function editAthlete(formData: FormData) {
  const slug = text(formData, "slug");
  const name = text(formData, "name");
  if (!slug || !name) return;
  updateAthlete(slug, {
    name,
    initials: text(formData, "initials"),
    sex: sex(formData),
    color: text(formData, "color"),
  });
  refresh();
}

export async function removeAthlete(formData: FormData) {
  const slug = text(formData, "slug");
  if (!slug || athleteHasData(slug)) return;
  deleteAthlete(slug);
  refresh();
}

export async function toggleEquipment(formData: FormData) {
  const slug = text(formData, "slug");
  const owned = text(formData, "owned") !== "1";
  setOwned(slug, owned);
  refresh();
}

export async function changeQuantity(formData: FormData) {
  setQuantity(text(formData, "slug"), number(formData, "quantity"));
  refresh();
}

export async function createEquipment(formData: FormData) {
  const name = text(formData, "name");
  if (!name) return;
  const kind = text(formData, "kind") || "item";
  const load = number(formData, "load");
  addEquipment({
    name,
    category: text(formData, "category") || "accessory",
    kind,
    loadValue: Number.isFinite(load) && load > 0 ? load : null,
    unit: text(formData, "unit") === "kg" ? "kg" : kind === "item" ? null : "lb",
    quantity: Number.isFinite(number(formData, "quantity")) ? number(formData, "quantity") : 1,
  });
  refresh();
}

export async function savePr(formData: FormData) {
  savePrRecord({
    athlete: text(formData, "athlete"),
    movement: text(formData, "movement"),
    date: text(formData, "date"),
    unit: text(formData, "unit"),
    notes: text(formData, "notes"),
    value: number(formData, "value"),
    minutes: number(formData, "minutes"),
    seconds: number(formData, "seconds"),
    rounds: number(formData, "rounds"),
    reps: number(formData, "reps"),
  });
  refresh();
}

export async function removePr(formData: FormData) {
  const id = number(formData, "id");
  if (Number.isFinite(id)) deletePr(id);
  refresh();
}

export async function createMovement(formData: FormData) {
  const name = text(formData, "name");
  const scoreKind = text(formData, "scoreKind");
  const category = text(formData, "category") || "lift";
  if (!name || !["load", "reps", "time", "rounds_reps"].includes(scoreKind)) return;
  addMovement(name, category, scoreKind);
  refresh();
}

export async function saveScore(formData: FormData) {
  saveScoreRecord({
    athlete: text(formData, "athlete"),
    partId: number(formData, "partId"),
    scoreType: text(formData, "scoreType"),
    minutes: number(formData, "minutes"),
    seconds: number(formData, "seconds"),
    reps: number(formData, "reps"),
    rounds: number(formData, "rounds"),
    load: number(formData, "load"),
    unit: text(formData, "unit"),
    notes: text(formData, "notes"),
  });
  refresh();
}

export async function removeScore(formData: FormData) {
  const id = number(formData, "id");
  if (Number.isFinite(id)) deleteScore(id);
  refresh();
}

export async function writeDay(formData: FormData) {
  const date = text(formData, "date");
  if (!isISODate(date)) return;
  const cap = number(formData, "timeCap");
  saveManualDay({
    date,
    title: text(formData, "title"),
    stimulus: text(formData, "stimulus"),
    warmup: text(formData, "warmup"),
    prep: text(formData, "prep"),
    strength: text(formData, "strength"),
    metcon: text(formData, "metcon"),
    scoreType: text(formData, "scoreType") || "time",
    timeCapMin: Number.isFinite(cap) && cap > 0 ? cap : null,
    cooldown: text(formData, "cooldown"),
  });
  refresh();
}

export async function restDay(formData: FormData) {
  const date = text(formData, "date");
  if (!isISODate(date)) return;
  setRestDay({ date, confirmScores: true });
  refresh();
}

export async function editDay(formData: FormData) {
  const date = text(formData, "date");
  if (!isISODate(date) || !getDay(date)) return;
  updateDayMeta(date, text(formData, "title") || "Workout", text(formData, "stimulus"));
  refresh();
}

export async function editPart(formData: FormData) {
  const id = number(formData, "id");
  if (!Number.isFinite(id)) return;
  updatePart(id, text(formData, "body"), text(formData, "format"));
  refresh();
}

export async function removeDay(formData: FormData) {
  const date = text(formData, "date");
  if (isISODate(date)) removeDayData({ date, confirmScores: true });
  refresh();
}
