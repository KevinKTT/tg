"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { removeDay } from "@/lib/actions";
import type { EquipmentRow, PartView, ScoreView } from "@/lib/db";
import {
  coachDose,
} from "@/lib/engine/roles";
import {
  doseValue,
  equipmentProfile,
  MOVEMENT_CATALOG,
  movementById,
  movementByName,
  movementDisplayName,
  movementEligible,
  type Dose,
  type DoseUnit,
  type EquipmentProfile,
  type MovementDose,
} from "@/lib/engine/movements";
import { renderPieceBody } from "@/lib/engine/class";
import { formatText, schemeMinutes, scoreTypeForScheme } from "@/lib/engine/scheme";
import {
  defaultDraftPiece,
  dosesOptional,
  draftFromDay,
  resolveMovementId,
  SCHEME_CHOICES,
  schemeChoiceFor,
  schemeFields,
  schemeForType,
  setSchemeField,
  type DayDraft,
  type DraftPiece,
  type DraftPieceKind,
  type SchemeChoice,
} from "@/lib/day-draft";
import { partDisplayName } from "@/lib/formats";

const HERO = new Set(["strength", "metcon", "skill"]);
const KIND_LABEL: Record<string, string> = {
  strength: "Strength",
  metcon: "Workout",
  skill: "Skill",
};
const KIND_OPTIONS: DraftPieceKind[] = ["metcon", "strength", "skill"];

type ApiResult = {
  ok: boolean;
  error?: string;
  code?: string;
  count?: number;
  draft?: DayDraft;
  warnings?: string[];
  warmup?: string[];
  prep?: string[];
  cooldown?: string[];
  clearedScores?: number;
};

async function readJson(response: Response): Promise<ApiResult> {
  const text = await response.text();
  try {
    return JSON.parse(text) as ApiResult;
  } catch {
    return { ok: false, error: text.slice(0, 240) || `The server returned ${response.status}.` };
  }
}

function movementDose(movement: MovementDose, scheme: DraftPiece["scheme"]): Dose {
  if (dosesOptional(scheme)) return movement.dose;
  if (doseValue(movement.dose)) return movement.dose;
  const definition = movementById(movement.id);
  return definition ? coachDose(definition, scheme) : { reps: 10 };
}

export function DayBuilder({
  date,
  title,
  stimulus,
  parts,
  equipment,
  scores,
  hasWorkout,
  defaultOpen = false,
}: {
  date: string;
  title: string;
  stimulus: string;
  parts: PartView[];
  equipment: EquipmentRow[];
  scores: ScoreView[];
  hasWorkout: boolean;
  defaultOpen?: boolean;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<DayDraft>(() => draftFromDay({ title, stimulus, parts }));
  const [open, setOpen] = useState(defaultOpen);
  const [pasted, setPasted] = useState("");
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [pending, setPending] = useState<"" | "parse" | "beautify" | "warmup" | "save">("");

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setDraft(draftFromDay({ title, stimulus, parts }));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [parts, title, stimulus]);

  const profile = useMemo(() => equipmentProfile(equipment), [equipment]);
  const scoreCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const score of scores) counts.set(score.partId, (counts.get(score.partId) ?? 0) + 1);
    return counts;
  }, [scores]);

  const affectedScores = useMemo(() => {
    const incoming = new Map(draft.pieces.flatMap((piece) => (piece.id ? [[piece.id, piece] as const] : [])));
    const affected: { name: string; count: number }[] = [];
    for (const part of parts) {
      if (!HERO.has(part.kind)) continue;
      const count = scoreCounts.get(part.id) ?? 0;
      if (!count) continue;
      const piece = incoming.get(part.id);
      if (!piece) {
        affected.push({ name: partDisplayName(part.kind, part.name), count });
        continue;
      }
      if (scoreTypeForScheme(piece.scheme) !== part.scoreType) {
        affected.push({ name: partDisplayName(part.kind, part.name), count });
      }
    }
    return affected;
  }, [draft.pieces, parts, scoreCounts]);
  const scoreTotal = affectedScores.reduce((sum, item) => sum + item.count, 0);

  function replacePiece(index: number, next: DraftPiece) {
    setDraft((current) => ({ ...current, pieces: current.pieces.map((piece, item) => (item === index ? next : piece)) }));
  }

  function addPiece(kind: DraftPieceKind) {
    setDraft((current) => ({ ...current, pieces: [...current.pieces, defaultDraftPiece(kind)] }));
  }

  function removePiece(index: number) {
    const piece = draft.pieces[index];
    if (!piece) return;
    if (piece.movements.some((movement) => movement.id) && !window.confirm(`Remove ${piece.name || KIND_LABEL[piece.kind]}?`)) {
      return;
    }
    setDraft((current) => ({ ...current, pieces: current.pieces.filter((_, item) => item !== index) }));
  }

  function movePiece(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= draft.pieces.length) return;
    setDraft((current) => {
      const pieces = [...current.pieces];
      [pieces[index], pieces[target]] = [pieces[target], pieces[index]];
      return { ...current, pieces };
    });
  }

  function setBlock(block: "warmup" | "prep" | "cooldown", lines: string[]) {
    setDraft((current) => ({ ...current, [block]: lines }));
  }

  function preparedDraft(): DayDraft {
    return {
      ...draft,
      title: draft.title.trim(),
      stimulus: draft.stimulus.trim(),
      warmup: draft.warmup.map((line) => line.trim()).filter(Boolean),
      prep: draft.prep.map((line) => line.trim()).filter(Boolean),
      cooldown: draft.cooldown.map((line) => line.trim()).filter(Boolean),
      pieces: draft.pieces.map((piece) => ({
        ...piece,
        name: piece.name.trim() || defaultDraftPiece(piece.kind).name,
        movements: piece.movements
          .filter((movement) => movement.id)
          .map((movement) => ({ ...movement, dose: movementDose(movement, piece.scheme) })),
      })),
    };
  }

  function validate(): string | null {
    if (draft.pieces.length === 0) return "Add at least one workout piece.";
    for (const piece of draft.pieces) {
      if (!piece.movements.some((movement) => movement.id)) {
        return `Add a movement to ${piece.name || KIND_LABEL[piece.kind]}.`;
      }
    }
    return null;
  }

  async function runParse(mode: "parse" | "beautify") {
    if (!pasted.trim()) {
      setError("Paste a workout first.");
      return;
    }
    if (
      (draft.pieces.some((piece) => piece.movements.some((movement) => movement.id)) ||
        draft.warmup.length ||
        draft.prep.length ||
        draft.cooldown.length) &&
      !window.confirm("Replace the current draft with the pasted workout?")
    ) {
      return;
    }
    setPending(mode);
    setError("");
    setWarnings([]);
    try {
      const response = await fetch(`/api/day/${mode}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: pasted }),
      });
      const data = await readJson(response);
      if (!data.ok || !data.draft) {
        setError(data.error || "Could not read that workout.");
        return;
      }
      setDraft(data.draft);
      setWarnings(data.warnings ?? []);
    } catch {
      setError("Could not reach the importer.");
    } finally {
      setPending("");
    }
  }

  async function runWarmup() {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    const prepared = preparedDraft();
    if (!prepared.pieces.some((piece) => piece.movements.length)) {
      setError("Add a workout piece with a movement first.");
      return;
    }
    if (
      (draft.warmup.length || draft.prep.length || draft.cooldown.length) &&
      !window.confirm("Replace the current warm-up, prep, and cool-down?")
    ) {
      return;
    }
    setPending("warmup");
    setError("");
    try {
      const response = await fetch("/api/day/warmup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, draft: prepared }),
      });
      const data = await readJson(response);
      if (!data.ok) {
        setError(data.error || "Could not generate the warm-up.");
        return;
      }
      setDraft((current) => ({
        ...current,
        warmup: data.warmup ?? [],
        prep: data.prep ?? [],
        cooldown: data.cooldown ?? [],
      }));
    } catch {
      setError("Could not reach the coach engine.");
    } finally {
      setPending("");
    }
  }

  async function submitSave(prepared: DayDraft, confirmed: boolean) {
    setPending("save");
    setError("");
    try {
      const response = await fetch("/api/day/save", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, draft: prepared, confirmScores: confirmed }),
      });
      const data = await readJson(response);
      if (data.ok) {
        setWarnings([]);
        setPending("");
        if (!defaultOpen) setOpen(false);
        router.refresh();
        return;
      }
      if (data.code === "scores" && !confirmed) {
        setPending("");
        if (window.confirm(`${data.error || "Scores will be cleared."} Continue?`)) {
          await submitSave(prepared, true);
        }
        return;
      }
      setError(data.error || "Could not save the workout.");
    } catch {
      setError("Could not reach the server.");
    } finally {
      setPending("");
    }
  }

  function runSave() {
    const problem = validate();
    if (problem) {
      setError(problem);
      return;
    }
    if (
      scoreTotal > 0 &&
      !window.confirm(
        `Saving will clear ${scoreTotal} logged score${scoreTotal === 1 ? "" : "s"} on ${affectedScores
          .map((item) => item.name)
          .join(", ")}. Continue?`,
      )
    ) {
      return;
    }
    void submitSave(preparedDraft(), scoreTotal > 0);
  }

  return (
    <details className="card" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>{hasWorkout ? "Edit day" : "Build the day"}</summary>
      <div className="stack" style={{ marginTop: "0.8rem" }}>
        <details>
          <summary>Paste or import a workout</summary>
          <div className="stack" style={{ marginTop: "0.6rem" }}>
            <textarea
              className="area area-note"
              value={pasted}
              maxLength={20_000}
              placeholder="Paste an AMRAP, an EMOM, or a whole workout with warm-up and cool-down."
              onChange={(event) => setPasted(event.target.value)}
            />
            <div className="chips">
              <button className="btn" type="button" disabled={pending !== ""} onClick={() => void runParse("parse")}>
                {pending === "parse" ? "Parsing…" : "Parse"}
              </button>
              <button className="btn" type="button" disabled={pending !== ""} onClick={() => void runParse("beautify")}>
                {pending === "beautify" ? "Formatting…" : "Beautify with AI"}
              </button>
              <button className="btn" type="button" disabled={pending !== ""} onClick={() => void runWarmup()}>
                {pending === "warmup" ? "Generating…" : "Generate warm-up, prep, cool-down"}
              </button>
            </div>
            <p className="faint">
              Parse is deterministic. Beautify only formats and splits the paste; it does not change the workout.
            </p>
            {pending === "beautify" ? <p className="faint">Formatting with AI. This can take a minute.</p> : null}
            {warnings.length ? (
              <div className="stack" style={{ gap: "0.2rem" }}>
                {warnings.map((warning, index) => (
                  <p className="faint" key={`${warning}-${index}`}>
                    {warning}
                  </p>
                ))}
              </div>
            ) : null}
          </div>
        </details>

        {error ? <p className="error">{error}</p> : null}

        <div className="stack" style={{ gap: "0.5rem" }}>
          <input
            className="field"
            value={draft.title}
            placeholder="Workout title"
            onChange={(event) => setDraft((current) => ({ ...current, title: event.target.value }))}
          />
          <textarea
            className="area"
            value={draft.stimulus}
            placeholder="Stimulus — one line on effort and pacing"
            onChange={(event) => setDraft((current) => ({ ...current, stimulus: event.target.value }))}
          />
        </div>

        <LineBlock label="Warm-up" lines={draft.warmup} onChange={(lines) => setBlock("warmup", lines)} />
        <LineBlock label="Workout prep" lines={draft.prep} onChange={(lines) => setBlock("prep", lines)} />
        <LineBlock label="Cool-down" lines={draft.cooldown} onChange={(lines) => setBlock("cooldown", lines)} />
        <p className="faint">
          Leave a block blank and Save generates it from the workout. The Generate button above fills all three.
        </p>

        {draft.pieces.map((piece, index) => (
          <PieceEditor
            key={piece.id ?? `new-${index}`}
            piece={piece}
            index={index}
            profile={profile}
            canRemove={draft.pieces.length > 1}
            onChange={(next) => replacePiece(index, next)}
            onRemove={() => removePiece(index)}
            onMove={(direction) => movePiece(index, direction)}
          />
        ))}

        <div className="chips">
          <button className="chip" type="button" onClick={() => addPiece("metcon")}>
            + workout
          </button>
          <button className="chip" type="button" onClick={() => addPiece("strength")}>
            + strength
          </button>
          <button className="chip" type="button" onClick={() => addPiece("skill")}>
            + skill
          </button>
        </div>

        {scoreTotal > 0 ? (
          <p className="banner">
            Saving will clear {scoreTotal} logged score{scoreTotal === 1 ? "" : "s"} on{" "}
            {affectedScores.map((item) => `${item.name} (${item.count})`).join(", ")}.
          </p>
        ) : null}
        {error ? <p className="error">{error}</p> : null}

        <div className="chips">
          <button className="btn btn-primary" type="button" disabled={pending !== ""} onClick={runSave}>
            {pending === "save" ? "Saving…" : "Save workout"}
          </button>
          {hasWorkout ? (
            <form
              action={removeDay}
              onSubmit={(event) => {
                if (!window.confirm("Delete this day and its scores?")) event.preventDefault();
              }}
            >
              <input type="hidden" name="date" value={date} />
              <button className="btn btn-danger" type="submit">
                Delete day
              </button>
            </form>
          ) : null}
        </div>
      </div>
    </details>
  );
}

function SchemeTextInput({
  value,
  placeholder,
  onCommit,
}: {
  value: string;
  placeholder?: string;
  onCommit: (text: string) => void;
}) {
  const [text, setText] = useState(value);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setText(value);
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [value]);

  return (
    <input
      className="field"
      type="text"
      value={text}
      placeholder={placeholder}
      onChange={(event) => setText(event.target.value)}
      onBlur={() => {
        onCommit(text);
        setText(value);
      }}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          onCommit(text);
          setText(value);
        }
      }}
    />
  );
}

function LineBlock({ label, lines, onChange }: { label: string; lines: string[]; onChange: (lines: string[]) => void }) {  return (
    <section className="stack" style={{ gap: "0.4rem" }}>
      <p className="kicker">{label}</p>
      {lines.map((line, index) => (
        <div className="row" key={index}>
          <input
            className="field"
            style={{ flex: "1 1 12rem" }}
            value={line}
            placeholder="Add a line"
            onChange={(event) => {
              const next = [...lines];
              next[index] = event.target.value;
              onChange(next);
            }}
          />
          <button className="chip" type="button" onClick={() => onChange(lines.filter((_, item) => item !== index))}>
            Remove
          </button>
        </div>
      ))}
      <button className="chip" type="button" onClick={() => onChange([...lines, ""])}>
        + line
      </button>
    </section>
  );
}

function PieceEditor({
  piece,
  index,
  profile,
  canRemove,
  onChange,
  onRemove,
  onMove,
}: {
  piece: DraftPiece;
  index: number;
  profile: EquipmentProfile;
  canRemove: boolean;
  onChange: (piece: DraftPiece) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const optional = dosesOptional(piece.scheme);
  const preview = renderPieceBody({
    kind: piece.kind,
    name: piece.name,
    scheme: piece.scheme,
    movements: piece.movements.filter((movement) => movement.id),
    estimatedDurationMin: schemeMinutes(piece.scheme),
  });
  const fields = schemeFields(piece.scheme);

  return (
    <section className="card stack" style={{ marginBottom: 0 }}>
      <div className="spread">
        <div className="row">
          <select
            className="select"
            value={piece.kind}
            onChange={(event) => onChange({ ...piece, kind: event.target.value as DraftPieceKind })}
          >
            {KIND_OPTIONS.map((kind) => (
              <option value={kind} key={kind}>
                {KIND_LABEL[kind]}
              </option>
            ))}
          </select>
          <input
            className="field"
            style={{ maxWidth: "12rem" }}
            value={piece.name}
            placeholder="Piece name"
            onChange={(event) => onChange({ ...piece, name: event.target.value })}
          />
        </div>
        <div className="chips">
          <button className="chip" type="button" onClick={() => onMove(-1)} title="Move up">
            ↑
          </button>
          <button className="chip" type="button" onClick={() => onMove(1)} title="Move down">
            ↓
          </button>
          {canRemove ? (
            <button className="chip" type="button" onClick={onRemove}>
              Remove
            </button>
          ) : null}
        </div>
      </div>

      <input
        className="field"
        value={piece.cue ?? ""}
        placeholder="Note or cue (optional), e.g. Weight vest or Rest 2:00 between rounds"
        onChange={(event) => onChange({ ...piece, cue: event.target.value })}
      />

      {piece.converted ? <p className="faint">Converted from text. Check the scheme and movements.</p> : null}

      <div className="row">
        <select
          className="select"
          value={schemeChoiceFor(piece.scheme)}
          onChange={(event) => onChange({ ...piece, scheme: schemeForType(event.target.value as SchemeChoice, piece.scheme) })}
        >
          {SCHEME_CHOICES.map((choice) => (
            <option value={choice.id} key={choice.id}>
              {choice.label}
            </option>
          ))}
        </select>
        <span className="faint">Scheme</span>
      </div>

      {fields.length ? (
        <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(8.5rem, 1fr))", gap: "0.5rem" }}>
          {fields.map((field) => (
            <label className="stack" style={{ gap: "0.2rem" }} key={field.key}>
              <span className="faint">{field.label}</span>
              {field.kind === "select" ? (
                <select
                  className="select"
                  value={String(field.value ?? "")}
                  onChange={(event) => onChange({ ...piece, scheme: setSchemeField(piece.scheme, field.key, event.target.value) })}
                >
                  {(field.options ?? []).map((option) => (
                    <option value={option.value} key={option.value}>
                      {option.label}
                    </option>
                  ))}
                </select>
              ) : field.kind === "text" ? (
                <SchemeTextInput
                  value={String(field.value ?? "")}
                  placeholder={field.placeholder}
                  onCommit={(value) => onChange({ ...piece, scheme: setSchemeField(piece.scheme, field.key, value) })}
                />
              ) : (
                <input
                  className="field"
                  type="number"
                  min={field.min}
                  value={field.value ?? ""}
                  placeholder={field.placeholder}
                  onChange={(event) => onChange({ ...piece, scheme: setSchemeField(piece.scheme, field.key, event.target.value) })}
                />
              )}
            </label>
          ))}
        </div>
      ) : null}

      <div className="stack" style={{ gap: "0.4rem" }}>
        <p className="board-scheme" style={{ fontSize: "1.2rem", margin: "0.2rem 0" }}>
          {formatText(piece.scheme)}
        </p>
        <p className="pre">{preview || "Add a movement to see the preview."}</p>
      </div>

      <div className="stack" style={{ gap: "0.5rem" }}>
        {optional ? <p className="faint">The scheme owns the dose for this piece.</p> : null}
        {piece.movements.map((movement, movementIndex) => (
          <MovementEditor
            key={`${movement.id}-${movementIndex}`}
            movement={movement}
            scheme={piece.scheme}
            profile={profile}
            optional={optional}
            canRemove={piece.movements.length > 1}
            onChange={(next) =>
              onChange({
                ...piece,
                movements: piece.movements.map((item, position) => (position === movementIndex ? next : item)),
              })
            }
            onRemove={() =>
              onChange({ ...piece, movements: piece.movements.filter((_, position) => position !== movementIndex) })
            }
            onMove={(direction) => {
              const target = movementIndex + direction;
              if (target < 0 || target >= piece.movements.length) return;
              const movements = [...piece.movements];
              [movements[movementIndex], movements[target]] = [movements[target], movements[movementIndex]];
              onChange({ ...piece, movements });
            }}
          />
        ))}
      </div>
      <button
        className="chip"
        type="button"
        onClick={() => onChange({ ...piece, movements: [...piece.movements, { id: "", dose: {} }] })}
      >
        + movement
      </button>
      <span className="faint">Piece {index + 1}</span>
    </section>
  );
}

function MovementEditor({
  movement,
  scheme,
  profile,
  optional,
  canRemove,
  onChange,
  onRemove,
  onMove,
}: {
  movement: MovementDose;
  scheme: DraftPiece["scheme"];
  profile: EquipmentProfile;
  optional: boolean;
  canRemove: boolean;
  onChange: (movement: MovementDose) => void;
  onRemove: () => void;
  onMove: (direction: -1 | 1) => void;
}) {
  const definition = movementById(movement.id);
  const amount = doseValue(movement.dose);
  const unit: DoseUnit = amount?.unit ?? "reps";
  const unowned = definition ? !movementEligible(definition, profile) : false;

  function setDose(nextUnit: DoseUnit, value: number | null) {
    if (value == null || !Number.isFinite(value) || value <= 0) {
      onChange({ ...movement, dose: {} });
      return;
    }
    const dose: Dose = { [nextUnit]: Math.round(value) };
    if (nextUnit === "reps") {
      if (movement.dose.eachSide === true) dose.eachSide = true;
      else if (movement.dose.eachSide === false) dose.eachSide = false;
    }
    onChange({ ...movement, dose });
  }

  return (
    <div
      className="stack"
      style={{ gap: "0.4rem", border: "1px solid var(--color-line)", borderRadius: "0.8rem", padding: "0.6rem" }}
    >
      <div className="row">
        <div style={{ flex: "1 1 13rem" }}>
          <MovementPicker
            value={movement.id}
            profile={profile}
            onPick={(id) => {
              if (id === movement.id) return;
              const definition = movementById(id);
              const dose = definition ? coachDose(definition, scheme) : doseValue(movement.dose) ? movement.dose : { reps: 10 };
              onChange({ id, dose });
            }}
          />
        </div>
        <div className="chips">
          <button className="chip" type="button" onClick={() => onMove(-1)} title="Move up">
            ↑
          </button>
          <button className="chip" type="button" onClick={() => onMove(1)} title="Move down">
            ↓
          </button>
          {canRemove ? (
            <button className="chip" type="button" onClick={onRemove}>
              Remove
            </button>
          ) : null}
        </div>
      </div>
      {unowned ? <p className="faint">Needs {definition?.equipment.join(", ") || "equipment you do not own"}.</p> : null}
      {optional ? (
        <p className="faint">Dose comes from the scheme.</p>
      ) : (
        <div className="row">
          <select className="select" value={unit} onChange={(event) => setDose(event.target.value as DoseUnit, amount?.value ?? 10)}>
            <option value="reps">Reps</option>
            <option value="cal">Calories</option>
            <option value="meters">Meters</option>
            <option value="seconds">Seconds</option>
          </select>
          <input
            className="field"
            style={{ maxWidth: "7rem" }}
            type="number"
            min={1}
            value={amount?.value ?? ""}
            placeholder="Dose"
            onChange={(event) => setDose(unit, event.target.value === "" ? null : Number(event.target.value))}
          />
          {definition?.unilateral && unit === "reps" ? (
            <label className="row">
              <input
                type="checkbox"
                checked={movement.dose.eachSide !== false}
                onChange={(event) => onChange({ ...movement, dose: { ...movement.dose, eachSide: event.target.checked } })}
              />
              Each side
            </label>
          ) : null}
        </div>
      )}
    </div>
  );
}

function MovementPicker({
  value,
  profile,
  onPick,
}: {
  value: string;
  profile: EquipmentProfile;
  onPick: (id: string) => void;
}) {
  const [query, setQuery] = useState(() => movementDisplayName(value));
  const [open, setOpen] = useState(false);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setQuery(movementDisplayName(value));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [value]);

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const pool = needle
      ? MOVEMENT_CATALOG.filter((movement) =>
          [movement.name, ...movement.aliases].some((term) => term.toLowerCase().includes(needle)),
        )
      : MOVEMENT_CATALOG.filter((movement) => movementEligible(movement, profile));
    return pool.slice(0, 10);
  }, [query, profile]);

  function choose(id: string, label: string) {
    setQuery(label);
    onPick(id);
    setOpen(false);
  }

  function commit(text: string) {
    const trimmed = text.trim();
    if (!trimmed) {
      setOpen(false);
      return;
    }
    const known =
      movementById(trimmed) ??
      movementByName(trimmed) ??
      MOVEMENT_CATALOG.find(
        (movement) =>
          movement.name.toLowerCase() === trimmed.toLowerCase() ||
          movement.aliases.some((alias) => alias.toLowerCase() === trimmed.toLowerCase()),
      );
    if (known) {
      choose(known.id, known.name);
      return;
    }
    choose(resolveMovementId(trimmed), trimmed);
  }

  return (
    <div className="picker">
      <input
        className="field"
        value={query}
        placeholder="Search movements"
        onChange={(event) => {
          setQuery(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        onBlur={() => {
          if (query.trim() !== movementDisplayName(value)) commit(query);
          else setOpen(false);
        }}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            if (matches[0]) choose(matches[0].id, matches[0].name);
            else commit(query);
          } else if (event.key === "Escape") {
            setOpen(false);
          }
        }}
      />
      {open ? (
        <div className="picker-list">
          {matches.map((movement) => (
            <button
              type="button"
              className="picker-option"
              key={movement.id}
              data-on={movement.id === value ? "true" : undefined}
              onMouseDown={(event) => {
                event.preventDefault();
                choose(movement.id, movement.name);
              }}
            >
              <span>{movement.name}</span>
              <span className="picker-meta">{movement.modality}</span>
            </button>
          ))}
          {query.trim() && !matches.some((movement) => movement.name.toLowerCase() === query.trim().toLowerCase()) ? (
            <button
              type="button"
              className="picker-option"
              onMouseDown={(event) => {
                event.preventDefault();
                commit(query);
              }}
            >
              <span>Use “{query.trim()}”</span>
              <span className="picker-meta">custom</span>
            </button>
          ) : null}
          {!matches.length && !query.trim() ? <p className="picker-meta">No eligible movements found.</p> : null}
        </div>
      ) : null}
    </div>
  );
}
