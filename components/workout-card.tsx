"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { removeDay, removeScore, saveScore } from "@/lib/actions";
import { DAY_TRACK, focusLabel, type Sex } from "@/lib/athletes";
import { parseBoard, parseSummary, type BoardLine } from "@/lib/board";
import { clockWorkout } from "@/lib/clock";
import { capSecForPart, formatLabel, partDisplayName, scoreTypeForPart } from "@/lib/formats";
import { movementDisplayName } from "@/lib/engine/movements";
import { loadPrLinks } from "@/lib/pr-links";
import { scanMovements, stimulusForDisplay } from "@/lib/program";
import { findPercents } from "@/lib/resolve";
import { formatLoad, formatTime, higherIsBetter } from "@/lib/scoring";
import { closestLoad, formatPercentLoad, percentOf, type Plate } from "@/lib/scaling";
import type { DayView, EquipmentRow, MovementRow, PartView, PrRow, ScoreView } from "@/lib/db";
import { useAthlete } from "./athlete";
import { useClock } from "./clock";
import { TuneDay } from "./tune-day";
import { DayBuilder } from "./day-builder";

const KIND: Record<string, string> = {
  warmup: "Warm-up",
  prep: "Workout prep",
  strength: "Strength",
  metcon: "Workout",
  skill: "Skill",
  cooldown: "Cool-down",
};

const HERO = new Set(["strength", "metcon", "skill"]);

export function WorkoutCard({
  day,
  scores,
  prs,
  movements,
  equipment,
}: {
  day: DayView;
  scores: ScoreView[];
  prs: PrRow[];
  movements: MovementRow[];
  equipment: EquipmentRow[];
}) {
  const { athlete, current, unit } = useAthlete();
  const { register } = useClock();
  const person = current;
  const track = day.tracks.find((item) => item.track === DAY_TRACK) ?? day.tracks[0];
  const detected = useMemo(() => {
    if (day.status === "rest" || !track) return [];
    const heroParts = track.parts.filter((part) => HERO.has(part.kind));
    const structured = heroParts.flatMap((part) => part.movements ?? []);
    return structured.length
      ? [...new Map(structured.map((item) => [item.id, item])).values()].map((item) => ({
          slug: item.id,
          name: movementDisplayName(item.id),
        }))
      : scanMovements(heroParts.map((part) => part.body).join("\n")).map((hit) => ({
          slug: hit.slug,
          name: hit.slug.replace(/_/g, " "),
        }));
  }, [day, track]);
  const loadLinks = useMemo(() => loadPrLinks(detected, movements), [detected, movements]);
  const spec = useMemo(() => {
    if (!athlete || day.status === "rest" || !track) return null;
    return clockWorkout(
      day.format,
      day.date,
      athlete,
      track.parts.map((part) => ({
        ...part,
        scoreType: scoreTypeForPart(part, day.format),
      })),
    );
  }, [athlete, day, track]);

  useEffect(() => {
    if (day.status === "rest") {
      register(null);
      return;
    }
    // Load the session clock even on days with no scored piece so warm-up,
    // prep, and cool-down still have a total clock.
    register(spec, day.date);
    return () => register(null);
  }, [register, spec, day.date, day.status]);

  if (!person || !athlete) return null;

  if (day.status === "rest") {
    return (
      <section className="card stack">
        <p className="kicker">Rest</p>
        <h2>Take the day</h2>
        <p className="muted">No workout. Walk if you want, then leave it.</p>
        <DeleteDay date={day.date} />
      </section>
    );
  }

  if (!track) return null;
  const text = track.parts.map((part) => part.body).join("\n");
  const hits = findPercents(text);
  const kicker = [
    ...new Set([formatLabel(day.format), day.focus ? focusLabel(day.focus) : day.source].filter(Boolean)),
  ].join(" · ");
  const summary = parseSummary(track.summary);
  const heroes = track.parts.filter((part) => HERO.has(part.kind));
  const clockPartId = spec?.defaultId ?? track.parts.find((part) => part.kind === "metcon")?.id;
  const cooldownPartId = track.parts.find((part) => part.kind === "cooldown")?.id;
  const stimulus = stimulusForDisplay(day.stimulus);

  return (
    <div className="stack">
      <section className="board">
        <TuneDay date={day.date} hasScores={scores.length > 0} kicker={kicker} parts={track.parts} />
        <h2>{day.title}</h2>
        {stimulus ? <p className="board-stimulus">{stimulus}</p> : null}
        {summary.equipment.length ? <p className="board-gear">{summary.equipment.join(" · ")}</p> : null}
        <LoadLinks hasLoaded={loadLinks.hasLoaded} links={loadLinks.links} />

        {track.parts.map((part) => (
          <Piece
            key={part.id}
            part={part}
            date={day.date}
            dayFormat={day.format}
            showName={heroes.length > 1}
            anchor={part.id === clockPartId ? "workout" : part.id === cooldownPartId ? "cooldown" : undefined}
          />
        ))}
        {cooldownPartId == null ? <div data-clock-anchor="cooldown" aria-hidden /> : null}
        {hits.length ? (
          <LoadCallout hits={hits} athlete={person.slug} sex={person.sex} unit={unit} prs={prs} movements={movements} equipment={equipment} />
        ) : null}
      </section>

      {track.parts.map((part) => {
        const scoreType = scoreTypeForPart(part, day.format);
        if (scoreType === "none") return null;
        const mine = scores.find((score) => score.partId === part.id && score.athleteSlug === athlete);
        return (
          <section className="card" key={part.id}>
            <p className="kicker">Score</p>
            <h3>{partDisplayName(part.kind, part.name)}</h3>
            <ScoreForm
              partId={part.id}
              scoreType={scoreType}
              athlete={athlete}
              unit={unit}
              existing={mine?.display}
              existingId={mine?.id}
              existingNotes={mine?.notes}
            />
            {mine && scoreType !== "done" ? (
              <form
                action={removeScore}
                onSubmit={(event) => {
                  if (!window.confirm(`Clear your score of ${mine.display}?`)) event.preventDefault();
                }}
              >
                <input type="hidden" name="id" value={mine.id} />
                <button className="btn" type="submit" style={{ marginTop: "0.6rem" }}>
                  Clear {mine.display}
                </button>
              </form>
            ) : null}
          </section>
        );
      })}

      <DayBoard scores={scores} parts={track.parts} dayFormat={day.format} />

      <DayBuilder
        key={day.date}
        date={day.date}
        title={day.title}
        stimulus={day.stimulus}
        parts={track.parts}
        equipment={equipment}
        scores={scores}
        hasWorkout
      />
    </div>
  );
}

function checksKey(date: string, partId: number) {
  return `tg-board:${date}:${partId}`;
}

function readChecks(date: string, partId: number) {
  try {
    const raw = localStorage.getItem(checksKey(date, partId));
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((item) => Number.isInteger(item)) : [];
  } catch {
    return [];
  }
}

function Piece({
  part,
  date,
  dayFormat,
  showName,
  anchor,
}: {
  part: PartView;
  date: string;
  dayFormat: string;
  showName: boolean;
  anchor?: string;
}) {
  const hero = HERO.has(part.kind);
  const lines = parseBoard(part.body);
  const label = KIND[part.kind] || part.kind;
  const displayName = partDisplayName(part.kind, part.name);
  const [done, setDone] = useState<number[]>([]);

  useEffect(() => {
    /* eslint-disable react-hooks/set-state-in-effect */
    setDone(readChecks(date, part.id));
    /* eslint-enable react-hooks/set-state-in-effect */
  }, [date, part.id]);

  function toggle(index: number) {
    setDone((current) => {
      const next = current.includes(index) ? current.filter((item) => item !== index) : [...current, index];
      try {
        localStorage.setItem(checksKey(date, part.id), JSON.stringify(next));
      } catch {
        // Storage can be blocked. The check still shows for this view.
      }
      return next;
    });
  }

  return (
    <div className={hero ? "board-piece board-hero" : "board-piece"} data-kind={part.kind} data-clock-anchor={anchor}>
      <p className="kicker">{label}</p>
      {showName && displayName && displayName !== label ? <h3 className="board-piece-name">{displayName}</h3> : null}
      {part.format ? (
        <p className="board-scheme">
          {part.format}
          {capSecForPart(part, dayFormat) ? (
            <span className="board-cap"> · Cap {formatTime(capSecForPart(part, dayFormat) ?? 0)}</span>
          ) : null}
        </p>
      ) : capSecForPart(part, dayFormat) ? (
        <p className="board-scheme">Cap {formatTime(capSecForPart(part, dayFormat) ?? 0)}</p>
      ) : null}
      {lines.length ? <BoardLines lines={lines} done={done} onToggle={toggle} /> : part.body ? <p className="pre">{part.body}</p> : null}
    </div>
  );
}

function BoardLines({ lines, done, onToggle }: { lines: BoardLine[]; done: number[]; onToggle: (index: number) => void }) {
  return (
    <div className="move-list">
      {lines.map((line, index) =>
        line.type === "note" ? (
          <p className="board-note" key={index}>
            {line.text}
          </p>
        ) : (
          <button
            type="button"
            className="move"
            key={index}
            data-done={done.includes(index) ? "true" : "false"}
            aria-pressed={done.includes(index)}
            onClick={() => onToggle(index)}
          >
            <span className="move-reps">{line.reps}</span>
            <span className="move-name">{line.name}</span>
            {line.scales.map((scale) => (
              <span className="scale-line" key={scale.label}>
                <span className="scale-label">{scale.label}</span>
                {scale.text}
              </span>
            ))}
          </button>
        ),
      )}
    </div>
  );
}

function LoadLinks({ hasLoaded, links }: { hasLoaded: boolean; links: { href: string; name: string }[] }) {
  if (!hasLoaded) return null;
  return (
    <div className="load-links">
      <span className="load-label">Loads</span>
      {links.map((link) => (
        <Link key={link.href} className="chip" href={link.href}>
          {link.name} PRs
        </Link>
      ))}
      <Link className="chip" href="/prs">
        {links.length ? "All PRs" : "Open PRs"}
      </Link>
    </div>
  );
}

function LoadCallout({
  hits,
  athlete,
  sex,
  unit,
  prs,
  movements,
  equipment,
}: {
  hits: { pct: number; slug: string; label: string }[];
  athlete: string;
  sex: Sex;
  unit: "lb" | "kg";
  prs: PrRow[];
  movements: MovementRow[];
  equipment: EquipmentRow[];
}) {
  const rows = hits.flatMap((hit) => {
    const movement = movements.find((item) => item.slug === hit.slug);
    if (!movement || movement.scoreKind !== "load") return [];
    const best = prs
      .filter((row) => row.athleteSlug === athlete && row.movementSlug === hit.slug)
      .sort((a, b) => b.value - a.value)[0];
    if (!best) return [`${hit.pct}% ${hit.label}: no PR logged`];
    const target = percentOf(best.value, hit.pct);
    const bar = barWeight(sex, equipment);
    const plates = plateList(equipment);
    const loaded = bar ? closestLoad(target, bar, plates) : null;
    const raw = formatPercentLoad(target, unit);
    const snap = loaded ? `${formatLoad(loaded.loaded, unit)} · ${loaded.label}` : "no bar marked";
    return [`${hit.pct}% ${hit.label}: ${raw} → ${snap}`];
  });
  if (!rows.length) return null;
  return (
    <div>
      {rows.map((row) => (
        <p key={row} className="board-callout">
          {row}
        </p>
      ))}
    </div>
  );
}

function ScoreForm({
  partId,
  scoreType,
  athlete,
  unit,
  existing,
  existingId,
  existingNotes,
}: {
  partId: number;
  scoreType: string;
  athlete: string;
  unit: "lb" | "kg";
  existing?: string;
  existingId?: number;
  existingNotes?: string;
}) {
  const [pending, setPending] = useState(false);

  if (scoreType === "done") {
    return (
      <label className="row" style={{ marginTop: "0.8rem" }}>
        <input
          type="checkbox"
          checked={Boolean(existingId)}
          disabled={pending}
          onChange={(event) => {
            const checked = event.target.checked;
            setPending(true);
            const form = new FormData();
            if (checked) {
              form.set("partId", String(partId));
              form.set("athlete", athlete);
              form.set("scoreType", "done");
              void saveScore(form).finally(() => setPending(false));
              return;
            }
            if (!existingId) {
              setPending(false);
              return;
            }
            form.set("id", String(existingId));
            void removeScore(form).finally(() => setPending(false));
          }}
        />
        Done
      </label>
    );
  }

  return (
    <form action={saveScore} className="stack" style={{ marginTop: "0.8rem" }}>
      <input type="hidden" name="partId" value={partId} />
      <input type="hidden" name="athlete" value={athlete} />
      <input type="hidden" name="scoreType" value={scoreType} />
      <input type="hidden" name="unit" value={unit} />
      {scoreType === "time" ? (
        <div className="score-grid">
          <input className="field" name="minutes" type="number" min="0" placeholder="Min" required />
          <input className="field" name="seconds" type="number" min="0" max="59" placeholder="Sec" required />
        </div>
      ) : null}
      {scoreType === "reps" ? <input className="field" name="reps" type="number" min="0" placeholder="Reps" required /> : null}
      {scoreType === "rounds_reps" ? (
        <div className="score-grid">
          <input className="field" name="rounds" type="number" min="0" placeholder="Rounds" required />
          <input className="field" name="reps" type="number" min="0" placeholder="Reps" required />
        </div>
      ) : null}
      {scoreType === "load" ? (
        <input className="field" name="load" type="number" min="0" step="0.5" placeholder={`Load (${unit})`} required />
      ) : null}
      <input className="field" name="notes" placeholder="Note, optional" defaultValue={existingNotes} />
      <button className="btn btn-primary" type="submit">
        {existing ? `Update ${existing}` : "Log score"}
      </button>
    </form>
  );
}

function DayBoard({ scores, parts, dayFormat }: { scores: ScoreView[]; parts: PartView[]; dayFormat: string }) {
  const { members } = useAthlete();
  const groups = new Map<string, ScoreView[]>();
  for (const score of scores) {
    const part = parts.find((item) => item.id === score.partId);
    const scoreType = part ? scoreTypeForPart(part, dayFormat) : score.scoreType;
    if (scoreType === "none") continue;
    const typed = { ...score, scoreType };
    const key = `${typed.partKind}:${typed.partName}:${typed.scoreType}`;
    groups.set(key, [...(groups.get(key) ?? []), typed]);
  }
  if (groups.size === 0) return null;
  return (
    <section className="card">
      <p className="kicker">Today</p>
      <h3>Board</h3>
      {[...groups.entries()].map(([key, rows]) => {
        const done = rows[0]?.scoreType === "done";
        const direction = rows[0]?.scoreDirection === "asc" || !higherIsBetter(rows[0]?.scoreType || "");
        const ranked = done ? rows : [...rows].sort((a, b) => (direction ? a.valueNumeric - b.valueNumeric : b.valueNumeric - a.valueNumeric));
        return (
          <div key={key} style={{ marginTop: "0.7rem" }}>
            <p className="muted">{partDisplayName(rows[0].partKind, rows[0].partName)}</p>
            {members.map((member) => {
              const score = ranked.find((row) => row.athleteSlug === member.slug);
              const place = score ? ranked.findIndex((row) => row.id === score.id) + 1 : null;
              const note = score?.notes.trim();
              return (
                <div key={member.slug}>
                  <div className="spread">
                    <span>{member.initials}</span>
                    <span>
                      {score ? score.display : "—"} {place && !done && ranked.length > 1 ? <span className="faint">#{place}</span> : null}
                    </span>
                  </div>
                  {note ? <p className="score-note">{note}</p> : null}
                </div>
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

function DeleteDay({ date }: { date: string }) {
  return (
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
  );
}

function barWeight(sex: Sex, equipment: EquipmentRow[]) {
  const owned = equipment.filter((item) => item.owned && item.kind === "bar" && item.loadValue);
  const womens = owned.find((item) => item.slug === "womens_bar");
  const mens = owned.find((item) => item.slug === "mens_bar");
  if (sex === "f" && womens?.loadValue) return womens.loadValue;
  return mens?.loadValue ?? womens?.loadValue ?? owned[0]?.loadValue ?? null;
}

function plateList(equipment: EquipmentRow[]): Plate[] {
  return equipment
    .filter((item) => item.owned && item.kind === "plate" && item.loadValue && item.quantity >= 2)
    .map((item) => ({
      lb: item.unit === "kg" ? item.loadValue! * 2.2046226218 : item.loadValue!,
      quantity: item.quantity,
      label: `${item.loadValue} ${item.unit}`,
    }));
}
