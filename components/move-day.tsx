"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { addDays, formatLong, todayISO } from "@/lib/dates";

type Mode = "move" | "copy";

type TransferResponse = {
  ok?: boolean;
  error?: string;
  code?: string;
  status?: string;
  scoreCount?: number;
  count?: number;
};

function scoreLabel(count: number) {
  return `${count} logged score${count === 1 ? "" : "s"}`;
}

export function MoveDay({ date, scoreCount }: { date: string; scoreCount: number }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("move");
  const [target, setTarget] = useState(() => (date < todayISO() ? todayISO() : addDays(date, 1)));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const [copied, setCopied] = useState("");

  function close() {
    setOpen(false);
    setError("");
    setCopied("");
  }

  async function transfer(confirmOverwrite = false, confirmSourceScores = false) {
    if (!target) {
      setError("Pick a day.");
      return;
    }
    if (target === date) {
      setError("Pick a different day.");
      return;
    }
    if (mode === "move" && scoreCount > 0 && !confirmSourceScores) {
      if (!window.confirm(`This day has ${scoreLabel(scoreCount)}. Moving the workout will delete them. Continue?`)) return;
      confirmSourceScores = true;
    }

    setPending(true);
    setError("");
    try {
      const response = await fetch("/api/day/transfer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          from: date,
          to: target,
          mode,
          confirmOverwrite,
          confirmSourceScores,
        }),
      });
      const data = (await response.json().catch(() => null)) as TransferResponse | null;

      if (response.status === 409 && data?.code === "source-scores" && !confirmSourceScores) {
        const count = data.count ?? scoreCount;
        if (window.confirm(`This day has ${scoreLabel(count)}. Moving the workout will delete them. Continue?`)) {
          setPending(false);
          await transfer(confirmOverwrite, true);
        } else {
          setPending(false);
        }
        return;
      }

      if (response.status === 409 && data?.code === "exists" && !confirmOverwrite) {
        const what = data.status === "rest" ? "rest day" : "workout";
        const scores = data.scoreCount
          ? ` Its ${scoreLabel(data.scoreCount)} will be deleted.`
          : "";
        if (window.confirm(`${formatLong(target)} already has a ${what}. Replace it?${scores}`)) {
          setPending(false);
          await transfer(true, confirmSourceScores);
        } else {
          setPending(false);
        }
        return;
      }

      if (!response.ok || !data?.ok) {
        setError(data?.error || "Could not move the workout.");
        setPending(false);
        return;
      }

      if (mode === "move") {
        router.push(`/workout/${target}`);
        router.refresh();
        return;
      }

      setPending(false);
      setCopied(target);
      setOpen(false);
    } catch {
      setError("Could not reach the server.");
      setPending(false);
    }
  }

  return (
    <div className="stack" style={{ borderTop: "1px solid var(--line)", paddingTop: "0.9rem" }}>
      <div>
        <p className="kicker">Reschedule</p>
        <h3>Move or copy this day</h3>
      </div>

      {open ? (
        <form
          className="stack"
          onSubmit={(event) => {
            event.preventDefault();
            void transfer();
          }}
        >
          <div className="row">
            <button
              className="btn"
              type="button"
              aria-pressed={mode === "move"}
              onClick={() => setMode("move")}
              disabled={pending}
            >
              Move
            </button>
            <button
              className="btn"
              type="button"
              aria-pressed={mode === "copy"}
              onClick={() => setMode("copy")}
              disabled={pending}
            >
              Copy
            </button>
          </div>
          <p className="muted">
            {mode === "move"
              ? scoreCount > 0
                ? `${scoreLabel(scoreCount)} will be deleted. The workout moves without them.`
                : "The workout leaves this day and appears on the day you pick."
              : scoreCount > 0
                ? "This day stays as it is. The copy starts with no scores."
                : "The workout is duplicated. This day stays as it is."}
          </p>
          <label className="stack" style={{ gap: "0.35rem" }}>
            <span className="kicker">New day</span>
            <input
              className="field"
              type="date"
              value={target}
              onChange={(event) => setTarget(event.target.value)}
              disabled={pending}
              required
            />
          </label>
          <div className="row">
            <button className="btn" type="button" onClick={() => setTarget(todayISO())} disabled={pending}>
              Today
            </button>
            <button className="btn" type="button" onClick={() => setTarget(addDays(todayISO(), 1))} disabled={pending}>
              Tomorrow
            </button>
          </div>
          {error ? <p className="error">{error}</p> : null}
          <div className="row">
            <button className="btn btn-primary" type="submit" disabled={pending}>
              {pending ? "Working…" : `${mode === "move" ? "Move" : "Copy"} to ${formatLong(target || todayISO())}`}
            </button>
            <button className="btn" type="button" onClick={close} disabled={pending}>
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          className="btn"
          type="button"
          onClick={() => {
            setOpen(true);
            setCopied("");
            setError("");
          }}
        >
          Move or copy to another day
        </button>
      )}

      {copied ? (
        <p className="muted">
          Copied to <Link href={`/workout/${copied}`}>{formatLong(copied)}</Link>.
        </p>
      ) : null}
    </div>
  );
}
