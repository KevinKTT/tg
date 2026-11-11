"use client";

import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { FOCUSES } from "@/lib/athletes";
import type { PartView } from "@/lib/db";
import { doseText, movementById } from "@/lib/engine/movements";
import type { Scheme } from "@/lib/engine/scheme";
import { clockFields, setClockField, type ClockFieldKey, type TunePartEdit } from "@/lib/tune";
import { Generating, readGenerate } from "./generating";

const RESTYLES = FOCUSES.filter((item) => item.id !== "rest");
const TUNE_KINDS = new Set(["strength", "metcon", "skill"]);
const KIND: Record<string, string> = {
  strength: "Strength",
  metcon: "Workout",
  skill: "Skill",
};

type PieceUi = {
  clockOn: boolean;
  clock: Scheme;
  original: Scheme;
  keep: boolean[];
};

function tunableParts(parts: PartView[]) {
  return parts.filter(
    (part) => TUNE_KINDS.has(part.kind) && part.scheme && part.movements && part.movements.length > 0,
  );
}

function initialPieces(parts: PartView[]): Record<number, PieceUi> {
  const next: Record<number, PieceUi> = {};
  for (const part of tunableParts(parts)) {
    const scheme = part.scheme;
    if (!scheme) continue;
    next[part.id] = {
      clockOn: true,
      clock: scheme,
      original: scheme,
      keep: (part.movements ?? []).map(() => true),
    };
  }
  return next;
}

function sameClock(left: Scheme, right: Scheme) {
  return JSON.stringify(left) === JSON.stringify(right);
}

export function TuneDay({
  date,
  hasScores,
  kicker,
  parts,
}: {
  date: string;
  hasScores: boolean;
  kicker: string;
  parts: PartView[];
}) {
  const router = useRouter();
  const [panel, setPanel] = useState<"" | "tune" | "rewrite">("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [wait, setWait] = useState("");
  const [pieces, setPieces] = useState<Record<number, PieceUi>>(() => initialPieces(parts));
  const tunable = useMemo(() => tunableParts(parts), [parts]);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setPieces(initialPieces(parts));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [parts]);

  function closeWait() {
    setWait("");
    setError("");
    setPending(false);
  }

  function toggle(next: "tune" | "rewrite") {
    setPanel((value) => (value === next ? "" : next));
    setError("");
  }

  const dirty =
    note.trim().length > 0 ||
    tunable.some((part) => {
      const ui = pieces[part.id];
      if (!ui) return false;
      return ui.keep.some((keep) => !keep) || (!ui.clockOn && !sameClock(ui.clock, ui.original));
    });

  async function runRewrite(intent: string, label: string) {
    if (hasScores && !window.confirm("Replace this day? Logged scores on it will be deleted.")) return;
    setPending(true);
    setError("");
    setWait(`Rewriting toward ${label.toLowerCase()}`);
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ date, mode: "rewrite", intent, note: undefined, force: hasScores }),
      });
      const data = await readGenerate(response);
      if (!data.ok) {
        setError(data.error || "Rewrite failed.");
        return;
      }
      setWait("");
      setPending(false);
      setPanel("");
      router.refresh();
    } catch {
      setError("Could not reach the coach.");
    }
  }

  async function runTune() {
    if (hasScores && !window.confirm("Replace this day? Logged scores on it will be deleted.")) return;
    const tune: TunePartEdit[] = tunable.map((part) => {
      const ui = pieces[part.id];
      return {
        part: part.id,
        clock: ui && !ui.clockOn ? ui.clock : null,
        keepMovements: (ui?.keep ?? []).flatMap((keep, index) => (keep ? [index] : [])),
      };
    });
    setPending(true);
    setError("");
    setWait("Tuning the workout");
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          date,
          mode: "tune",
          note: note.trim() || undefined,
          force: hasScores,
          tune,
        }),
      });
      const data = await readGenerate(response);
      if (!data.ok) {
        setError(data.error || "Tune failed.");
        return;
      }
      setWait("");
      setPending(false);
      setPanel("");
      setNote("");
      router.refresh();
    } catch {
      setError("Could not reach the coach.");
    }
  }

  function toggleClock(part: PartView) {
    setPieces((current) => {
      const ui = current[part.id];
      if (!ui) return current;
      const clockOn = !ui.clockOn;
      return { ...current, [part.id]: { ...ui, clockOn, clock: clockOn ? ui.original : ui.clock } };
    });
  }

  function changeClock(part: PartView, key: ClockFieldKey, raw: string) {
    const value = raw.trim() === "" ? null : Number(raw);
    setPieces((current) => {
      const ui = current[part.id];
      if (!ui) return current;
      return {
        ...current,
        [part.id]: { ...ui, clockOn: false, clock: setClockField(ui.clock, key, Number.isFinite(value) ? value : null) },
      };
    });
  }

  function toggleKeep(part: PartView, index: number) {
    setPieces((current) => {
      const ui = current[part.id];
      if (!ui) return current;
      const keep = [...ui.keep];
      keep[index] = !keep[index];
      return { ...current, [part.id]: { ...ui, keep } };
    });
  }

  function setAllKept(part: PartView, kept: boolean) {
    setPieces((current) => {
      const ui = current[part.id];
      if (!ui) return current;
      return { ...current, [part.id]: { ...ui, keep: ui.keep.map(() => kept) } };
    });
  }

  return (
    <div className="board-rewrite">
      {wait ? (
        <Generating title={wait} detail="Waiting on the coach. This usually takes a minute." error={error} onDismiss={closeWait} />
      ) : null}
      <div className="board-top">
        <p className="kicker">{kicker}</p>
        <div className="chips">
          <button className="chip" type="button" data-on={panel === "tune"} onClick={() => toggle("tune")} disabled={pending}>
            Tune
          </button>
          <button className="chip" type="button" data-on={panel === "rewrite"} onClick={() => toggle("rewrite")} disabled={pending}>
            Rewrite
          </button>
        </div>
      </div>

      {panel === "tune" ? (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            if (!dirty) return;
            void runTune();
          }}
        >
          <p className="faint">
            Everything is kept by default. Unlock only the clock or rows the coach may change. Warm-up, prep, and
            cool-down rebuild from the result. A different format or a full workout description rebuilds the day.
          </p>

          {tunable.length ? (
            <div className="stack">
              {tunable.map((part) => {
                const ui = pieces[part.id];
                if (!ui) return null;
                const fields = clockFields(ui.clock);
                return (
                  <section className="card stack" key={part.id}>
                    <div className="spread">
                      <div>
                        <p className="kicker">{KIND[part.kind] || part.kind}</p>
                        <h3>{part.format || part.name}</h3>
                      </div>
                      {fields.length ? (
                        <button
                          className="chip"
                          type="button"
                          data-on={ui.clockOn}
                          onClick={() => toggleClock(part)}
                          disabled={pending}
                        >
                          {ui.clockOn ? "Clock kept" : "Clock editable"}
                        </button>
                      ) : null}
                    </div>
                    {fields.length ? (
                      <div className="chips">
                        {fields.map((field) => (
                          <label className="row" key={field.key}>
                            <span className="faint">{field.label}</span>
                            <input
                              className="field"
                              type="number"
                              min={field.min}
                              value={field.value ?? ""}
                              placeholder="None"
                              style={{ maxWidth: "7rem" }}
                              disabled={pending}
                              onChange={(event) => changeClock(part, field.key, event.target.value)}
                            />
                          </label>
                        ))}
                      </div>
                    ) : (
                      <p className="faint">Sets and reps stay put unless the note asks for them.</p>
                    )}
                    <div className="spread">
                      <span className="muted">Rows</span>
                      <span className="chips">
                        <button className="chip" type="button" onClick={() => setAllKept(part, true)} disabled={pending}>
                          Keep all
                        </button>
                        <button className="chip" type="button" onClick={() => setAllKept(part, false)} disabled={pending}>
                          Unlock all
                        </button>
                      </span>
                    </div>
                    <div className="stack" style={{ gap: "0.35rem" }}>
                      {(part.movements ?? []).map((item, index) => {
                        const movement = movementById(item.id);
                        const label = movement ? `${doseText(movement, item.dose)} ${movement.name}`.trim() : item.id;
                        return (
                          <div className="spread" key={`${item.id}:${index}`}>
                            <span>{label}</span>
                            <button
                              className="chip"
                              type="button"
                              data-on={ui.keep[index] ?? true}
                              onClick={() => toggleKeep(part, index)}
                              disabled={pending}
                            >
                              {ui.keep[index] ?? true ? "Kept" : "Change"}
                            </button>
                          </div>
                        );
                      })}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            <p className="faint">
              This workout predates structured tuning. Describe the change and the coach will handle it.
            </p>
          )}

          <textarea
            className="area area-note"
            value={note}
            maxLength={400}
            placeholder="make it 20 minutes and use the rower instead of the jump rope"
            onChange={(event) => setNote(event.target.value)}
          />
          {error ? <p className="error">{error}</p> : null}
          <button className="btn btn-primary" type="submit" disabled={pending || !dirty}>
            Tune workout
          </button>
        </form>
      ) : null}

      {panel === "rewrite" ? (
        <div className="stack">
          <p className="faint">A focus restyles this workout.</p>
          <div className="chips">
            {RESTYLES.map((item) => (
              <button
                key={item.id}
                className="chip"
                type="button"
                disabled={pending}
                onClick={() => void runRewrite(item.id, item.label)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </div>
  );
}
