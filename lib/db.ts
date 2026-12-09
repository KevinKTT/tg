import fs from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { DAY_TRACK, defaultMemberColor, normalizeMemberColor, type Sex, type TrackId } from "./athletes";
import { EQUIPMENT, MOVEMENTS } from "./catalog";
import { parseScheme, formatText, type Scheme } from "./engine/scheme";
import type { MovementDose } from "./engine/movements";
import { env, loadEnv } from "./env";
import { isBetter } from "./scoring";

export type AthleteRow = {
  slug: string;
  name: string;
  initials: string;
  sex: Sex;
  color: string;
  sort: number;
};

export type AthleteSummary = AthleteRow & { hasData: boolean };

export type EquipmentRow = {
  slug: string;
  name: string;
  category: string;
  kind: string;
  loadValue: number | null;
  unit: string | null;
  quantity: number;
  owned: boolean;
  custom: boolean;
  sort: number;
};

export type MovementRow = {
  slug: string;
  name: string;
  category: string;
  scoreKind: string;
  sort: number;
  custom: boolean;
};

export type PrRow = {
  id: number;
  athleteSlug: string;
  movementSlug: string;
  value: number;
  unit: string;
  display: string;
  date: string;
  notes: string;
};

export type PartView = {
  id: number;
  kind: string;
  name: string;
  format: string;
  body: string;
  timeCapSec: number | null;
  estimatedDurationMin: number | null;
  scoreType: string;
  scoreDirection: string;
  repsPerRound: number | null;
  sortOrder: number;
  scheme: Scheme | null;
  movements: MovementDose[] | null;
};

export type TrackView = {
  id: number;
  track: TrackId;
  summary: string;
  parts: PartView[];
};

export type DayView = {
  id: number;
  date: string;
  title: string;
  stimulus: string;
  source: string;
  sourceText: string;
  focus: string;
  format: string;
  status: string;
  tracks: TrackView[];
};

export type ScoreView = {
  id: number;
  partId: number;
  athleteSlug: string;
  display: string;
  valueNumeric: number;
  notes: string;
  track: string;
  partName: string;
  partKind: string;
  scoreType: string;
  scoreDirection: string;
};

export type DayMark = {
  date: string;
  status: string;
  title: string;
  scoreCount: number;
  athleteCount: number;
  athleteSlugs: string[];
};

type SqlEquipment = {
  slug: string;
  name: string;
  category: string;
  kind: string;
  load_value: number | null;
  unit: string | null;
  quantity: number;
  owned: number;
  custom: number;
  sort: number;
};

let database: Database.Database | null = null;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS athletes (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  initials TEXT NOT NULL,
  sex TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  color TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS equipment (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  kind TEXT NOT NULL,
  load_value REAL,
  unit TEXT,
  quantity INTEGER NOT NULL DEFAULT 1,
  owned INTEGER NOT NULL DEFAULT 0,
  custom INTEGER NOT NULL DEFAULT 0,
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS movements (
  slug TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  score_kind TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0,
  custom INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS prs (
  id INTEGER PRIMARY KEY,
  athlete_slug TEXT NOT NULL,
  movement_slug TEXT NOT NULL,
  value REAL NOT NULL,
  unit TEXT NOT NULL,
  display TEXT NOT NULL,
  date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workout_days (
  id INTEGER PRIMARY KEY,
  date TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  stimulus TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL,
  source_text TEXT NOT NULL DEFAULT '',
  focus TEXT NOT NULL DEFAULT '',
  format TEXT NOT NULL DEFAULT '',
  program TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'published',
  equipment_snapshot TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS workout_tracks (
  id INTEGER PRIMARY KEY,
  day_id INTEGER NOT NULL REFERENCES workout_days(id) ON DELETE CASCADE,
  track TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  UNIQUE(day_id, track)
);
CREATE TABLE IF NOT EXISTS workout_parts (
  id INTEGER PRIMARY KEY,
  track_id INTEGER NOT NULL REFERENCES workout_tracks(id) ON DELETE CASCADE,
  sort_order INTEGER NOT NULL,
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  format TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL DEFAULT '',
  time_cap_sec INTEGER,
  estimated_duration_min INTEGER,
  score_type TEXT NOT NULL DEFAULT 'none',
  score_direction TEXT NOT NULL DEFAULT 'desc',
  reps_per_round INTEGER,
  scheme_json TEXT NOT NULL DEFAULT '',
  movements_json TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS scores (
  id INTEGER PRIMARY KEY,
  part_id INTEGER NOT NULL REFERENCES workout_parts(id) ON DELETE CASCADE,
  athlete_slug TEXT NOT NULL,
  display TEXT NOT NULL,
  value_numeric REAL NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(part_id, athlete_slug)
);
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_prs_lookup ON prs(athlete_slug, movement_slug);
CREATE INDEX IF NOT EXISTS idx_days_date ON workout_days(date);
`;

function mapEquipment(row: SqlEquipment): EquipmentRow {
  return {
    slug: row.slug,
    name: row.name,
    category: row.category,
    kind: row.kind,
    loadValue: row.load_value,
    unit: row.unit,
    quantity: row.quantity,
    owned: row.owned === 1,
    custom: row.custom === 1,
    sort: row.sort,
  };
}

function ensureColumn(db: Database.Database, table: string, column: string, ddl: string): boolean {
  const columns = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (columns.some((entry) => entry.name === column)) return false;
  db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
  return true;
}

export function databasePath(): string {
  loadEnv();
  return env("DATABASE_PATH") || path.join(process.cwd(), "data", "tg.sqlite");
}

export function getDb() {
  if (database) return database;
  const file = databasePath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new Database(file);
  db.pragma("journal_mode = WAL");
  db.pragma("synchronous = NORMAL");
  db.pragma("busy_timeout = 5000");
  db.pragma("foreign_keys = ON");
  db.exec(SCHEMA);
  ensureColumn(db, "workout_days", "format", "format TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "workout_days", "program", "program TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "workout_parts", "estimated_duration_min", "estimated_duration_min INTEGER");
  ensureColumn(db, "workout_parts", "scheme_json", "scheme_json TEXT NOT NULL DEFAULT ''");
  ensureColumn(db, "workout_parts", "movements_json", "movements_json TEXT NOT NULL DEFAULT ''");
  // Clean up tables left by an abandoned experiment in older builds.
  db.exec("DROP TABLE IF EXISTS archive_gear; DROP TABLE IF EXISTS archive_movements; DROP TABLE IF EXISTS archive_workouts; DROP TABLE IF EXISTS archive_deck;");
  if (ensureColumn(db, "athletes", "sort", "sort INTEGER NOT NULL DEFAULT 0")) {
    db.exec("UPDATE athletes SET sort = rowid");
  }
  if (ensureColumn(db, "athletes", "color", "color TEXT NOT NULL DEFAULT ''")) {
    const members = db.prepare("SELECT slug FROM athletes ORDER BY sort, name").all() as { slug: string }[];
    const assign = db.prepare("UPDATE athletes SET color = ? WHERE slug = ?");
    members.forEach((member, index) => assign.run(defaultMemberColor(index), member.slug));
  }
  seed(db);
  database = db;
  return db;
}

function seed(db: Database.Database) {
  const equipment = db.prepare(
    `INSERT OR IGNORE INTO equipment
      (slug, name, category, kind, load_value, unit, quantity, owned, custom, sort)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`,
  );
  const seedGear = db.transaction(() => {
    for (const item of EQUIPMENT) {
      equipment.run(
        item.slug,
        item.name,
        item.category,
        item.kind,
        item.loadValue,
        item.unit,
        item.quantity,
        item.sort,
      );
    }
  });
  seedGear();

  const movement = db.prepare(
    `INSERT INTO movements (slug, name, category, score_kind, sort, custom)
     VALUES (?, ?, ?, ?, ?, 0)
     ON CONFLICT(slug) DO UPDATE SET
       name = excluded.name,
       category = excluded.category,
       score_kind = excluded.score_kind,
       sort = excluded.sort
     WHERE movements.custom = 0`,
  );
  const seedMoves = db.transaction(() => {
    for (const item of MOVEMENTS) {
      movement.run(item.slug, item.name, item.category, item.scoreKind, item.sort);
    }
  });
  seedMoves();
}

function slugify(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40);
}

function defaultInitials(name: string): string {
  const words = name.split(/\s+/).filter(Boolean);
  if (words.length === 0) return "??";
  if (words.length === 1) return words[0].slice(0, 2);
  return words.slice(0, 2).map((word) => word[0]).join("");
}

function cleanInitials(name: string, initials: string): string {
  return (initials.trim() || defaultInitials(name)).toUpperCase().slice(0, 4);
}

export function listAthletes(): AthleteRow[] {
  return getDb()
    .prepare("SELECT slug, name, initials, sex, color, sort FROM athletes ORDER BY sort, name")
    .all() as AthleteRow[];
}

export function getAthlete(slug: string): AthleteRow | null {
  const row = getDb()
    .prepare("SELECT slug, name, initials, sex, color, sort FROM athletes WHERE slug = ?")
    .get(slug) as AthleteRow | undefined;
  return row ?? null;
}

export function athleteExists(slug: string): boolean {
  return Boolean(getDb().prepare("SELECT 1 FROM athletes WHERE slug = ?").get(slug));
}

export function athleteHasData(slug: string): boolean {
  const db = getDb();
  if (db.prepare("SELECT 1 FROM scores WHERE athlete_slug = ? LIMIT 1").get(slug)) return true;
  return Boolean(db.prepare("SELECT 1 FROM prs WHERE athlete_slug = ? LIMIT 1").get(slug));
}

export function listAthleteSummaries(): AthleteSummary[] {
  return listAthletes().map((member) => ({ ...member, hasData: athleteHasData(member.slug) }));
}

export function addAthlete(input: { name: string; initials: string; sex: Sex; color?: string }): string | null {
  const name = input.name.trim();
  if (!name) return null;
  const db = getDb();
  const base = slugify(name) || "member";
  let slug = base;
  let n = 2;
  const exists = db.prepare("SELECT 1 FROM athletes WHERE slug = ?");
  while (exists.get(slug)) {
    slug = `${base}-${n}`;
    n += 1;
  }
  const next = db.prepare("SELECT COALESCE(MAX(sort), 0) + 1 AS value FROM athletes").get() as { value: number };
  const color = normalizeMemberColor(input.color) || defaultMemberColor(next.value - 1);
  db.prepare("INSERT INTO athletes (slug, name, initials, sex, sort, color) VALUES (?, ?, ?, ?, ?, ?)").run(
    slug,
    name,
    cleanInitials(name, input.initials),
    input.sex,
    next.value,
    color,
  );
  return slug;
}

export function updateAthlete(slug: string, input: { name: string; initials: string; sex: Sex; color?: string }) {
  const name = input.name.trim();
  if (!name) return;
  const current = getAthlete(slug);
  if (!current) return;
  const color = normalizeMemberColor(input.color) || current.color || defaultMemberColor(current.sort - 1);
  getDb()
    .prepare("UPDATE athletes SET name = ?, initials = ?, sex = ?, color = ? WHERE slug = ?")
    .run(name, cleanInitials(name, input.initials), input.sex, color, slug);
}

export function deleteAthlete(slug: string) {
  const db = getDb();
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM scores WHERE athlete_slug = ?").run(slug);
    db.prepare("DELETE FROM prs WHERE athlete_slug = ?").run(slug);
    db.prepare("DELETE FROM athletes WHERE slug = ?").run(slug);
  });
  tx();
}

export function listEquipment(): EquipmentRow[] {
  const rows = getDb().prepare("SELECT * FROM equipment ORDER BY sort, name").all() as SqlEquipment[];
  return rows.map(mapEquipment);
}

export function countOwned(): number {
  const row = getDb().prepare("SELECT COUNT(*) AS n FROM equipment WHERE owned = 1").get() as { n: number };
  return row.n;
}

export function setOwned(slug: string, owned: boolean) {
  const db = getDb();
  const current = db.prepare("SELECT kind, quantity FROM equipment WHERE slug = ?").get(slug) as
    | { kind: string; quantity: number }
    | undefined;
  if (!current) return;
  let quantity = current.quantity;
  if (owned && quantity < 1 && current.kind !== "item") quantity = current.kind === "plate" || current.kind === "implement" ? 2 : 1;
  if (owned && current.kind === "kettlebell") quantity = Math.max(quantity, 1);
  db.prepare("UPDATE equipment SET owned = ?, quantity = ? WHERE slug = ?").run(owned ? 1 : 0, quantity, slug);
}

export function setQuantity(slug: string, quantity: number) {
  const next = Math.max(0, Math.round(quantity));
  getDb().prepare("UPDATE equipment SET quantity = ?, owned = CASE WHEN ? > 0 THEN 1 ELSE owned END WHERE slug = ?").run(next, next, slug);
}

export function addEquipment(input: {
  name: string;
  category: string;
  kind: string;
  loadValue: number | null;
  unit: string | null;
  quantity: number;
}) {
  const base = input.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "item";
  let slug = `custom-${base}`;
  const exists = getDb().prepare("SELECT 1 FROM equipment WHERE slug = ?");
  let n = 2;
  while (exists.get(slug)) {
    slug = `custom-${base}-${n}`;
    n += 1;
  }
  getDb()
    .prepare(
      `INSERT INTO equipment (slug, name, category, kind, load_value, unit, quantity, owned, custom, sort)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1, 1, 5000)`,
    )
    .run(slug, input.name.trim(), input.category, input.kind, input.loadValue, input.unit, Math.max(1, input.quantity));
}

export function listMovements(): MovementRow[] {
  const rows = getDb().prepare("SELECT * FROM movements ORDER BY sort, name").all() as {
    slug: string;
    name: string;
    category: string;
    score_kind: string;
    sort: number;
    custom: number;
  }[];
  return rows.map((row) => ({
    slug: row.slug,
    name: row.name,
    category: row.category,
    scoreKind: row.score_kind,
    sort: row.sort,
    custom: row.custom === 1,
  }));
}

export function addMovement(name: string, category: string, scoreKind: string) {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "move";
  let slug = `custom-${base}`;
  const exists = getDb().prepare("SELECT 1 FROM movements WHERE slug = ?");
  let n = 2;
  while (exists.get(slug)) {
    slug = `custom-${base}-${n}`;
    n += 1;
  }
  getDb()
    .prepare("INSERT INTO movements (slug, name, category, score_kind, sort, custom) VALUES (?, ?, ?, ?, 900, 1)")
    .run(slug, name.trim(), category, scoreKind);
}

export function listPrs(): PrRow[] {
  const rows = getDb()
    .prepare("SELECT id, athlete_slug, movement_slug, value, unit, display, date, notes FROM prs ORDER BY date DESC, id DESC")
    .all() as {
    id: number;
    athlete_slug: string;
    movement_slug: string;
    value: number;
    unit: string;
    display: string;
    date: string;
    notes: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    athleteSlug: row.athlete_slug,
    movementSlug: row.movement_slug,
    value: row.value,
    unit: row.unit,
    display: row.display,
    date: row.date,
    notes: row.notes,
  }));
}

export function bestPr(prs: PrRow[], athlete: string, movement: string, scoreKind: string): PrRow | null {
  const rows = prs.filter((row) => row.athleteSlug === athlete && row.movementSlug === movement);
  return rows.reduce<PrRow | null>((best, row) => {
    if (!best || isBetter(scoreKind, row.value, best.value)) return row;
    return best;
  }, null);
}

export function insertPr(input: Omit<PrRow, "id">): number {
  const result = getDb()
    .prepare(
      "INSERT INTO prs (athlete_slug, movement_slug, value, unit, display, date, notes) VALUES (?, ?, ?, ?, ?, ?, ?)",
    )
    .run(input.athleteSlug, input.movementSlug, input.value, input.unit, input.display, input.date, input.notes);
  return Number(result.lastInsertRowid);
}

export function getPr(id: number): PrRow | null {
  const row = getDb()
    .prepare("SELECT id, athlete_slug, movement_slug, value, unit, display, date, notes FROM prs WHERE id = ?")
    .get(id) as
    | {
        id: number;
        athlete_slug: string;
        movement_slug: string;
        value: number;
        unit: string;
        display: string;
        date: string;
        notes: string;
      }
    | undefined;
  if (!row) return null;
  return {
    id: row.id,
    athleteSlug: row.athlete_slug,
    movementSlug: row.movement_slug,
    value: row.value,
    unit: row.unit,
    display: row.display,
    date: row.date,
    notes: row.notes,
  };
}

export function updatePr(input: PrRow): boolean {
  const result = getDb()
    .prepare(
      `UPDATE prs
       SET athlete_slug = ?, movement_slug = ?, value = ?, unit = ?, display = ?, date = ?, notes = ?
       WHERE id = ?`,
    )
    .run(
      input.athleteSlug,
      input.movementSlug,
      input.value,
      input.unit,
      input.display,
      input.date,
      input.notes,
      input.id,
    );
  return result.changes > 0;
}

export function deletePr(id: number) {
  getDb().prepare("DELETE FROM prs WHERE id = ?").run(id);
}

function mapPart(row: {
  id: number;
  kind: string;
  name: string;
  format: string;
  body: string;
  time_cap_sec: number | null;
  estimated_duration_min: number | null;
  score_type: string;
  score_direction: string;
  reps_per_round: number | null;
  sort_order: number;
  scheme_json?: string;
  movements_json?: string;
}): PartView {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    format: row.format,
    body: row.body,
    timeCapSec: row.time_cap_sec,
    estimatedDurationMin: row.estimated_duration_min,
    scoreType: row.score_type,
    scoreDirection: row.score_direction,
    repsPerRound: row.reps_per_round,
    sortOrder: row.sort_order,
    scheme: parseScheme(row.scheme_json),
    movements: parseMovements(row.movements_json),
  };
}

function parseMovements(raw: string | null | undefined): MovementDose[] | null {
  if (!raw?.trim()) return null;
  try {
    const value = JSON.parse(raw) as MovementDose[];
    return Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

export function getDay(date: string): DayView | null {
  const db = getDb();
  const day = db.prepare("SELECT * FROM workout_days WHERE date = ?").get(date) as
    | {
        id: number;
        date: string;
        title: string;
        stimulus: string;
        source: string;
        source_text: string;
        focus: string;
        format: string;
        status: string;
      }
    | undefined;
  if (!day) return null;
  const tracks = db.prepare("SELECT * FROM workout_tracks WHERE day_id = ?").all(day.id) as {
    id: number;
    track: TrackId;
    summary: string;
  }[];
  const parts = db
    .prepare(
      `SELECT p.*, t.id AS track_id FROM workout_parts p
       JOIN workout_tracks t ON t.id = p.track_id
       WHERE t.day_id = ?
       ORDER BY p.sort_order, p.id`,
    )
    .all(day.id) as ({ track_id: number } & Parameters<typeof mapPart>[0])[];
  return {
    id: day.id,
    date: day.date,
    title: day.title,
    stimulus: day.stimulus,
    source: day.source,
    sourceText: day.source_text,
    focus: day.focus,
    format: day.format,
    status: day.status,
    tracks: tracks.map((track) => ({
      id: track.id,
      track: track.track,
      summary: track.summary,
      parts: parts.filter((part) => part.track_id === track.id).map(mapPart),
    })),
  };
}

export function dayHasScores(date: string): boolean {
  const row = getDb()
    .prepare(
      `SELECT COUNT(*) AS n FROM scores s
       JOIN workout_parts p ON p.id = s.part_id
       JOIN workout_tracks t ON t.id = p.track_id
       JOIN workout_days d ON d.id = t.day_id
       WHERE d.date = ?`,
    )
    .get(date) as { n: number };
  return row.n > 0;
}

export function listDays(from: string, to: string): DayMark[] {
  const rows = getDb()
    .prepare(
      `SELECT d.date, d.status, d.title,
        (SELECT COUNT(*) FROM scores s
          JOIN workout_parts p ON p.id = s.part_id
          JOIN workout_tracks t ON t.id = p.track_id
          WHERE t.day_id = d.id) AS score_count,
        (SELECT COUNT(DISTINCT s.athlete_slug) FROM scores s
          JOIN workout_parts p ON p.id = s.part_id
          JOIN workout_tracks t ON t.id = p.track_id
          WHERE t.day_id = d.id) AS athlete_count,
        (SELECT GROUP_CONCAT(DISTINCT s.athlete_slug) FROM scores s
          JOIN workout_parts p ON p.id = s.part_id
          JOIN workout_tracks t ON t.id = p.track_id
          WHERE t.day_id = d.id) AS athlete_slugs
       FROM workout_days d
       WHERE d.date >= ? AND d.date <= ?
       ORDER BY d.date`,
    )
    .all(from, to) as {
    date: string;
    status: string;
    title: string;
    score_count: number;
    athlete_count: number;
    athlete_slugs: string | null;
  }[];
  return rows.map((row) => {
    const athleteSlugs = row.athlete_slugs ? row.athlete_slugs.split(",").filter(Boolean) : [];
    return {
      date: row.date,
      status: row.status,
      title: row.title,
      scoreCount: row.score_count,
      athleteCount: row.athlete_count,
      athleteSlugs,
    };
  });
}

export function getScores(dayId: number): ScoreView[] {
  const rows = getDb()
    .prepare(
      `SELECT s.id, s.part_id, s.athlete_slug, s.display, s.value_numeric, s.notes,
              t.track, p.name AS part_name, p.kind AS part_kind, p.score_type, p.score_direction
       FROM scores s
       JOIN workout_parts p ON p.id = s.part_id
       JOIN workout_tracks t ON t.id = p.track_id
       WHERE t.day_id = ?`,
    )
    .all(dayId) as {
    id: number;
    part_id: number;
    athlete_slug: string;
    display: string;
    value_numeric: number;
    notes: string;
    track: string;
    part_name: string;
    part_kind: string;
    score_type: string;
    score_direction: string;
  }[];
  return rows.map((row) => ({
    id: row.id,
    partId: row.part_id,
    athleteSlug: row.athlete_slug,
    display: row.display,
    valueNumeric: row.value_numeric,
    notes: row.notes,
    track: row.track,
    partName: row.part_name,
    partKind: row.part_kind,
    scoreType: row.score_type,
    scoreDirection: row.score_direction,
  }));
}

export function upsertScore(input: {
  partId: number;
  athleteSlug: string;
  display: string;
  valueNumeric: number;
  notes: string;
}) {
  getDb()
    .prepare(
      `INSERT INTO scores (part_id, athlete_slug, display, value_numeric, notes)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(part_id, athlete_slug) DO UPDATE SET
         display = excluded.display,
         value_numeric = excluded.value_numeric,
         notes = excluded.notes`,
    )
    .run(input.partId, input.athleteSlug, input.display, input.valueNumeric, input.notes);
}

export function deleteScore(id: number) {
  getDb().prepare("DELETE FROM scores WHERE id = ?").run(id);
}

export function updateDayMeta(date: string, title: string, stimulus: string) {
  getDb().prepare("UPDATE workout_days SET title = ?, stimulus = ? WHERE date = ?").run(title, stimulus, date);
}

export function updatePart(id: number, body: string, format: string) {
  getDb()
    .prepare("UPDATE workout_parts SET body = ?, format = ?, scheme_json = '', movements_json = '' WHERE id = ?")
    .run(body, format, id);
}

export function deleteDay(date: string) {
  getDb().prepare("DELETE FROM workout_days WHERE date = ?").run(date);
}

type DayTransferRow = {
  id: number;
  title: string;
  stimulus: string;
  source: string;
  source_text: string;
  focus: string;
  format: string;
  program: string;
  status: string;
  equipment_snapshot: string;
};

/**
 * Clone a day and its tracks/parts onto another date. Scores are never copied,
 * so the new day starts with a clean scoreboard. The caller owns the
 * transaction.
 */
function cloneDayRows(db: Database.Database, from: string, to: string) {
  if (from === to) throw new Error("Pick a different day.");
  const source = db.prepare("SELECT * FROM workout_days WHERE date = ?").get(from) as DayTransferRow | undefined;
  if (!source) throw new Error("There is no workout on that day.");

  db.prepare("DELETE FROM workout_days WHERE date = ?").run(to);
  const inserted = db
    .prepare(
      `INSERT INTO workout_days
        (date, title, stimulus, source, source_text, focus, format, program, status, equipment_snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      to,
      source.title,
      source.stimulus,
      source.source,
      source.source_text,
      source.focus,
      source.format,
      source.program,
      source.status,
      source.equipment_snapshot,
    );
  const dayId = Number(inserted.lastInsertRowid);

  const insertTrack = db.prepare("INSERT INTO workout_tracks (day_id, track, summary) VALUES (?, ?, ?)");
  const insertPart = db.prepare(
    `INSERT INTO workout_parts
      (track_id, sort_order, kind, name, format, body, time_cap_sec, estimated_duration_min,
       score_type, score_direction, reps_per_round, scheme_json, movements_json)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const tracks = db
    .prepare("SELECT id, track, summary FROM workout_tracks WHERE day_id = ? ORDER BY id")
    .all(source.id) as { id: number; track: TrackId; summary: string }[];

  for (const track of tracks) {
    const trackId = Number(insertTrack.run(dayId, track.track, track.summary).lastInsertRowid);
    const parts = db
      .prepare(
        `SELECT sort_order, kind, name, format, body, time_cap_sec, estimated_duration_min,
                score_type, score_direction, reps_per_round, scheme_json, movements_json
         FROM workout_parts
         WHERE track_id = ?
         ORDER BY sort_order, id`,
      )
      .all(track.id) as {
      sort_order: number;
      kind: string;
      name: string;
      format: string;
      body: string;
      time_cap_sec: number | null;
      estimated_duration_min: number | null;
      score_type: string;
      score_direction: string;
      reps_per_round: number | null;
      scheme_json: string;
      movements_json: string;
    }[];

    for (const part of parts) {
      insertPart.run(
        trackId,
        part.sort_order,
        part.kind,
        part.name,
        part.format,
        part.body,
        part.time_cap_sec,
        part.estimated_duration_min,
        part.score_type,
        part.score_direction,
        part.reps_per_round,
        part.scheme_json,
        part.movements_json,
      );
    }
  }
}

/** Duplicate a day onto another date. Any existing destination day is replaced. */
export function copyDay(from: string, to: string) {
  const db = getDb();
  db.transaction(() => cloneDayRows(db, from, to))();
}

/**
 * Move the workout content onto another date, then remove the source day.
 * Logged scores stay behind and are deleted with the source.
 */
export function moveDay(from: string, to: string) {
  const db = getDb();
  db.transaction(() => {
    cloneDayRows(db, from, to);
    db.prepare("DELETE FROM workout_days WHERE date = ?").run(from);
  })();
}

export type GeneratedPart = {
  /** Existing part id when a manual edit updates an in-place piece. */
  id?: number;
  name: string;
  kind: "strength" | "metcon" | "skill";
  format: string;
  details: string;
  timeCapMin: number | null;
  estimatedDurationMin: number | null;
  scoreType: "time" | "reps" | "rounds_reps" | "load" | "done" | "none";
  repsPerRound: number | null;
  scheme?: Scheme | null;
  movements?: MovementDose[] | null;
};

export type GeneratedTrack = {
  summary: string;
  warmup: string;
  warmupDurationMin: number | null;
  prep: string;
  prepDurationMin: number | null;
  cooldown: string;
  cooldownDurationMin: number | null;
  parts: GeneratedPart[];
};

export function saveGeneratedDay(input: {
  date: string;
  title: string;
  stimulus: string;
  source: string;
  sourceText: string;
  focus: string;
  format: string;
  program?: string;
  status?: string;
  snapshot: string;
  track: GeneratedTrack;
}) {
  const db = getDb();
  const direction = (scoreType: string) => (scoreType === "time" ? "asc" : "desc");
  const tx = db.transaction(() => {
    db.prepare("DELETE FROM workout_days WHERE date = ?").run(input.date);
    const day = db
      .prepare(
        `INSERT INTO workout_days (date, title, stimulus, source, source_text, focus, format, program, status, equipment_snapshot)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.date,
        input.title,
        input.stimulus,
        input.source,
        input.sourceText,
        input.focus,
        input.format,
        input.program ?? "",
        input.status ?? "published",
        input.snapshot,
      );
    const dayId = Number(day.lastInsertRowid);
    const insertTrack = db.prepare("INSERT INTO workout_tracks (day_id, track, summary) VALUES (?, ?, ?)");
    const insertPart = db.prepare(
      `INSERT INTO workout_parts
        (track_id, sort_order, kind, name, format, body, time_cap_sec, estimated_duration_min, score_type, score_direction, reps_per_round, scheme_json, movements_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    const body = input.track;
    const inserted = insertTrack.run(dayId, DAY_TRACK, body.summary);
    const trackId = Number(inserted.lastInsertRowid);
    insertPart.run(trackId, 0, "warmup", "Warm-up", "", body.warmup, null, body.warmupDurationMin, "none", "desc", null, "", "");
    if (body.prep.trim()) {
      insertPart.run(trackId, 1, "prep", "Workout prep", "", body.prep, null, body.prepDurationMin, "none", "desc", null, "", "");
    }
    body.parts.forEach((part, index) => {
      insertPart.run(
        trackId,
        index + 2,
        part.kind,
        part.name,
        part.format,
        part.details,
        part.timeCapMin ? Math.round(part.timeCapMin * 60) : null,
        part.estimatedDurationMin,
        part.scoreType,
        direction(part.scoreType),
        part.repsPerRound,
        part.scheme ? JSON.stringify(part.scheme) : "",
        part.movements ? JSON.stringify(part.movements) : "",
      );
    });
    insertPart.run(trackId, 100, "cooldown", "Cool-down", "", body.cooldown, null, body.cooldownDurationMin, "none", "desc", null, "", "");
  });
  tx();
}

export class ScoreClearRequiredError extends Error {
  readonly count: number;
  constructor(count: number) {
    super(`${count} logged score${count === 1 ? "" : "s"} would be cleared.`);
    this.name = "ScoreClearRequiredError";
    this.count = count;
  }
}

/**
 * Update a day in place. Existing parts keep their ids, so scores survive when
 * the score type does not change. Removed pieces and score-type changes clear
 * only the scores they own, and only when the caller has confirmed.
 */
export function saveDayEdits(input: {
  date: string;
  title: string;
  stimulus: string;
  source: string;
  sourceText: string;
  focus: string;
  format: string;
  program?: string;
  status?: string;
  snapshot: string;
  track: GeneratedTrack;
  confirmScoreClear?: boolean;
}): { clearedScores: number } {
  const db = getDb();
  const direction = (scoreType: string) => (scoreType === "time" ? "asc" : "desc");
  const tx = db.transaction(() => {
    const existingDay = db.prepare("SELECT id FROM workout_days WHERE date = ?").get(input.date) as { id: number } | undefined;
    let dayId: number;
    if (existingDay) {
      dayId = existingDay.id;
      db.prepare(
        `UPDATE workout_days
         SET title = ?, stimulus = ?, source = ?, source_text = ?, focus = ?, format = ?, program = ?, status = ?, equipment_snapshot = ?
         WHERE id = ?`,
      ).run(
        input.title,
        input.stimulus,
        input.source,
        input.sourceText,
        input.focus,
        input.format,
        input.program ?? "",
        input.status ?? "published",
        input.snapshot,
        dayId,
      );
    } else {
      const inserted = db
        .prepare(
          `INSERT INTO workout_days (date, title, stimulus, source, source_text, focus, format, program, status, equipment_snapshot)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          input.date,
          input.title,
          input.stimulus,
          input.source,
          input.sourceText,
          input.focus,
          input.format,
          input.program ?? "",
          input.status ?? "published",
          input.snapshot,
        );
      dayId = Number(inserted.lastInsertRowid);
    }

    const existingTrack = db
      .prepare("SELECT id FROM workout_tracks WHERE day_id = ? AND track = ?")
      .get(dayId, DAY_TRACK) as { id: number } | undefined;
    let trackId: number;
    if (existingTrack) {
      trackId = existingTrack.id;
      db.prepare("UPDATE workout_tracks SET summary = ? WHERE id = ?").run(input.track.summary, trackId);
    } else {
      const inserted = db
        .prepare("INSERT INTO workout_tracks (day_id, track, summary) VALUES (?, ?, ?)")
        .run(dayId, DAY_TRACK, input.track.summary);
      trackId = Number(inserted.lastInsertRowid);
    }

    const existingParts = db
      .prepare("SELECT id, kind, score_type FROM workout_parts WHERE track_id = ? ORDER BY sort_order, id")
      .all(trackId) as { id: number; kind: string; score_type: string }[];
    const scoreCount = db.prepare("SELECT COUNT(*) AS n FROM scores WHERE part_id = ?");
    const countScores = (partId: number) => (scoreCount.get(partId) as { n: number }).n;

    const heroKinds = new Set(["strength", "metcon", "skill"]);
    const incomingIds = new Set(
      input.track.parts.flatMap((part) => (part.id && Number.isInteger(part.id) ? [part.id] : [])),
    );
    const existingHero = existingParts.filter((part) => heroKinds.has(part.kind));
    const removed = existingHero.filter((part) => !incomingIds.has(part.id));
    const existingById = new Map(existingParts.map((part) => [part.id, part]));

    let wouldClear = 0;
    for (const part of removed) wouldClear += countScores(part.id);
    for (const part of input.track.parts) {
      if (!part.id) continue;
      const old = existingById.get(part.id);
      if (old && old.score_type !== part.scoreType) wouldClear += countScores(part.id);
    }
    if (wouldClear > 0 && !input.confirmScoreClear) {
      throw new ScoreClearRequiredError(wouldClear);
    }

    let clearedScores = 0;
    for (const part of removed) {
      clearedScores += countScores(part.id);
      db.prepare("DELETE FROM workout_parts WHERE id = ?").run(part.id);
    }

    const updatePartRow = db.prepare(
      `UPDATE workout_parts
       SET sort_order = ?, kind = ?, name = ?, format = ?, body = ?, time_cap_sec = ?, estimated_duration_min = ?,
           score_type = ?, score_direction = ?, reps_per_round = ?, scheme_json = ?, movements_json = ?
       WHERE id = ?`,
    );
    const insertPartRow = db.prepare(
      `INSERT INTO workout_parts
        (track_id, sort_order, kind, name, format, body, time_cap_sec, estimated_duration_min, score_type, score_direction, reps_per_round, scheme_json, movements_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );

    input.track.parts.forEach((part, index) => {
      const sortOrder = index + 2;
      if (part.id) {
        const old = existingById.get(part.id);
        if (old && old.score_type !== part.scoreType) {
          clearedScores += countScores(part.id);
          db.prepare("DELETE FROM scores WHERE part_id = ?").run(part.id);
        }
        if (old) {
          updatePartRow.run(
            sortOrder,
            part.kind,
            part.name,
            part.format,
            part.details,
            part.timeCapMin ? Math.round(part.timeCapMin * 60) : null,
            part.estimatedDurationMin,
            part.scoreType,
            direction(part.scoreType),
            part.repsPerRound,
            part.scheme ? JSON.stringify(part.scheme) : "",
            part.movements ? JSON.stringify(part.movements) : "",
            part.id,
          );
          return;
        }
      }
      // An id from another day (or no id) becomes a new piece.
      insertPartRow.run(
        trackId,
        sortOrder,
        part.kind,
        part.name,
        part.format,
        part.details,
        part.timeCapMin ? Math.round(part.timeCapMin * 60) : null,
        part.estimatedDurationMin,
        part.scoreType,
        direction(part.scoreType),
        part.repsPerRound,
        part.scheme ? JSON.stringify(part.scheme) : "",
        part.movements ? JSON.stringify(part.movements) : "",
      );
    });

    const upsertSpecial = (kind: string, name: string, sortOrder: number, body: string, duration: number | null) => {
      const existing = existingParts.find((part) => part.kind === kind);
      if (existing) {
        db.prepare(
          `UPDATE workout_parts
           SET sort_order = ?, name = ?, format = '', body = ?, time_cap_sec = NULL, estimated_duration_min = ?,
               score_type = 'none', score_direction = 'desc', reps_per_round = NULL, scheme_json = '', movements_json = ''
           WHERE id = ?`,
        ).run(sortOrder, name, body, duration, existing.id);
      } else {
        insertPartRow.run(trackId, sortOrder, kind, name, "", body, null, duration, "none", "desc", null, "", "");
      }
    };

    upsertSpecial("warmup", "Warm-up", 0, input.track.warmup, input.track.warmupDurationMin);
    if (input.track.prep.trim()) {
      upsertSpecial("prep", "Workout prep", 1, input.track.prep, input.track.prepDurationMin);
    } else {
      const prep = existingParts.find((part) => part.kind === "prep");
      if (prep) db.prepare("DELETE FROM workout_parts WHERE id = ?").run(prep.id);
    }
    upsertSpecial("cooldown", "Cool-down", 100, input.track.cooldown, input.track.cooldownDurationMin);

    return { clearedScores };
  });
  return tx();
}

function manualScheme(scoreType: GeneratedPart["scoreType"], capMin: number | null): Scheme | null {
  const cap = capMin && capMin > 0 ? capMin : null;
  if (scoreType === "time") return { type: "for_time", capMin: cap ?? undefined };
  if (scoreType === "rounds_reps") return { type: "amrap", minutes: cap ?? 12 };
  if (scoreType === "reps") return { type: "max_reps", minutes: cap ?? 6 };
  if (scoreType === "load") return { type: "max_load", repMax: 3 };
  return null;
}

export function saveManualDay(input: {
  date: string;
  title: string;
  stimulus: string;
  warmup: string;
  prep: string;
  strength: string;
  metcon: string;
  scoreType: string;
  timeCapMin: number | null;
  cooldown: string;
}) {
  const scoreType = (["time", "reps", "rounds_reps", "load", "done", "none"].includes(input.scoreType)
    ? input.scoreType
    : "time") as GeneratedPart["scoreType"];
  const parts: GeneratedPart[] = [];
  if (input.strength.trim()) {
    parts.push({
      name: "Strength",
      kind: "strength",
      format: "",
      details: input.strength.trim(),
      timeCapMin: null,
      estimatedDurationMin: null,
      scoreType: "none",
      repsPerRound: null,
    });
  }
  parts.push({
    name: "Workout",
    kind: "metcon",
    format: "",
    details: input.metcon.trim(),
    timeCapMin: scoreType === "time" ? input.timeCapMin : null,
    estimatedDurationMin: null,
    scoreType,
    repsPerRound: null,
  });
  const scheme = manualScheme(scoreType, input.timeCapMin);
  if (scheme) {
    const part = parts[parts.length - 1];
    part.scheme = scheme;
    part.format = formatText(scheme);
    part.timeCapMin = scheme.type === "for_time" || scheme.type === "chipper" || scheme.type === "ladder" ? scheme.capMin ?? null : null;
  }
  const track: GeneratedTrack = {
    summary: "Written in the garage.",
    warmup: input.warmup.trim(),
    warmupDurationMin: null,
    prep: input.prep.trim(),
    prepDurationMin: null,
    cooldown: input.cooldown.trim(),
    cooldownDurationMin: null,
    parts,
  };
  saveGeneratedDay({
    date: input.date,
    title: input.title.trim() || "Garage workout",
    stimulus: input.stimulus.trim(),
    source: "manual",
    sourceText: "",
    focus: "mixed",
    format: "",
    snapshot: "[]",
    track,
  });
}

export function markRest(date: string) {
  const track: GeneratedTrack = {
    summary: "",
    warmup: "Walk, or skip it.",
    warmupDurationMin: null,
    prep: "",
    prepDurationMin: null,
    cooldown: "Easy stretch if you want it.",
    cooldownDurationMin: null,
    parts: [],
  };
  saveGeneratedDay({
    date,
    title: "Rest",
    stimulus: "Rest day.",
    source: "manual",
    sourceText: "",
    focus: "rest",
    format: "",
    status: "rest",
    snapshot: "[]",
    track,
  });
}
