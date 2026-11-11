import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { MEMBER_COLORS } from "../lib/athletes";

test("members keep colors and the calendar reports who logged a day", async () => {
  process.env.DATABASE_PATH = path.join(mkdtempSync(path.join(tmpdir(), "tg-colors-")), "tg.sqlite");
  const { addAthlete, getDay, listAthletes, listDays, saveGeneratedDay, updateAthlete, upsertScore } =
    await import("../lib/db");

  const kt = addAthlete({ name: "Katie", initials: "KT", sex: "f" });
  const ht = addAthlete({ name: "Hannah", initials: "HT", sex: "f" });
  assert.ok(kt);
  assert.ok(ht);

  const members = listAthletes();
  assert.equal(members[0].color, MEMBER_COLORS[0]);
  assert.equal(members[1].color, MEMBER_COLORS[1]);

  updateAthlete(kt, { name: "Katie", initials: "KT", sex: "f", color: "#123456" });
  assert.equal(listAthletes().find((member) => member.slug === kt)?.color, "#123456");

  saveGeneratedDay({
    date: "2026-11-11",
    title: "Test day",
    stimulus: "",
    source: "manual",
    sourceText: "",
    focus: "mixed",
    format: "",
    snapshot: "[]",
    track: {
      summary: "",
      warmup: "",
      warmupDurationMin: null,
      prep: "",
      prepDurationMin: null,
      cooldown: "",
      cooldownDurationMin: null,
      parts: [
        {
          name: "Workout",
          kind: "metcon",
          format: "For time",
          details: "- 10 Air Squat",
          timeCapMin: 12,
          estimatedDurationMin: 12,
          scoreType: "time",
          repsPerRound: null,
        },
      ],
    },
  });

  const part = getDay("2026-11-11")?.tracks[0]?.parts.find((item) => item.kind === "metcon");
  assert.ok(part);
  upsertScore({ partId: part.id, athleteSlug: kt, display: "10:00", valueNumeric: 600, notes: "" });
  upsertScore({ partId: part.id, athleteSlug: ht, display: "11:00", valueNumeric: 660, notes: "" });

  const [mark] = listDays("2026-11-11", "2026-11-11");
  assert.equal(mark.athleteCount, 2);
  assert.deepEqual([...mark.athleteSlugs].sort(), [kt, ht].sort());
});
