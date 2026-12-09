import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

process.env.DATABASE_PATH = path.join(mkdtempSync(path.join(tmpdir(), "tg-agent-")), "tg.sqlite");
process.env.AGENT_API_TOKEN = "agent-test-token";

import { GET as agentAthletes } from "../app/api/agent/athletes/route";
import { GET as agentDay } from "../app/api/agent/day/route";
import { POST as agentParse } from "../app/api/agent/day/parse/route";
import { POST as agentRemove } from "../app/api/agent/day/remove/route";
import { POST as agentRest } from "../app/api/agent/day/rest/route";
import { POST as agentSave } from "../app/api/agent/day/save/route";
import { POST as agentTransfer } from "../app/api/agent/day/transfer/route";
import { GET as agentDays } from "../app/api/agent/days/route";
import { GET as agentOpenApi } from "../app/api/agent/openapi.json/route";
import { DELETE as agentPrDelete, GET as agentPrGet, PATCH as agentPrPatch } from "../app/api/agent/pr/[id]/route";
import { POST as agentPr } from "../app/api/agent/pr/route";
import { GET as agentPrs } from "../app/api/agent/prs/route";
import { POST as agentScore } from "../app/api/agent/score/route";
import { GET as publicAgentOpenApi } from "../app/agent-openapi.json/route";
import { POST as publicParse } from "../app/api/day/parse/route";
import { POST as publicSave } from "../app/api/day/save/route";
import { POST as publicTransfer } from "../app/api/day/transfer/route";
import { GET as publicLlms } from "../app/llms.txt/route";
import agentOpenApiSpec from "../lib/agent-openapi.json";
import { draftFromDay } from "../lib/day-draft";
import { addAthlete, getDay, getPr, getScores, listPrs, saveGeneratedDay, upsertScore } from "../lib/db";
import { AGENT_LLMS_TEXT } from "../lib/llms";

const TOKEN = "agent-test-token";
const AUTH = { authorization: `Bearer ${TOKEN}` };

type Json = Record<string, unknown>;

function request(url: string, init: RequestInit = {}) {
  return new Request(`http://localhost${url}`, init);
}

function post(url: string, body: unknown, headers: Record<string, string> = AUTH) {
  return request(url, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
}

function send(method: string, url: string, body?: unknown, headers: Record<string, string> = AUTH) {
  return request(url, {
    method,
    headers: { "content-type": "application/json", ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

async function read(response: Response) {
  return {
    status: response.status,
    cache: response.headers.get("cache-control"),
    body: (await response.json()) as Json,
  };
}

function asRecord(value: unknown): Json {
  return (value ?? {}) as Json;
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

const member = addAthlete({ name: "Katie", initials: "KT", sex: "f" });
if (!member) throw new Error("Could not create the test member.");
const MEMBER: string = member;

function seedDay(date: string, title = "Test day") {
  saveGeneratedDay({
    date,
    title,
    stimulus: "Short and sharp.",
    source: "manual",
    sourceText: "",
    focus: "mixed",
    format: "for_time",
    snapshot: "[]",
    track: {
      summary: "Test summary",
      warmup: "- 5 min Bike",
      warmupDurationMin: 5,
      prep: "- 5 inch worm",
      prepDurationMin: 4,
      cooldown: "- 3 min walk",
      cooldownDurationMin: 3,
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
          scheme: { type: "for_time", capMin: 12 },
          movements: [{ id: "air-squat", dose: { reps: 10 } }],
        },
      ],
    },
  });
  const day = getDay(date);
  assert.ok(day);
  return day;
}

function addScore(date: string) {
  const day = getDay(date);
  assert.ok(day);
  const part = day.tracks[0]?.parts.find((item) => item.kind === "metcon");
  assert.ok(part);
  upsertScore({ partId: part.id, athleteSlug: MEMBER, display: "9:30", valueNumeric: 570, notes: "" });
  return day;
}

function draftFor(date: string) {
  const day = getDay(date);
  assert.ok(day);
  const track = day.tracks.find((item) => item.track === "day") ?? day.tracks[0];
  return draftFromDay({ title: day.title, stimulus: day.stimulus, parts: track?.parts ?? [] });
}

function prContext(id: string) {
  return { params: Promise.resolve({ id }) };
}

function agentCalls(headers: Record<string, string>) {
  return [
    agentDay(request("/api/agent/day?date=2026-12-01", { headers })),
    agentDays(request("/api/agent/days?from=2026-12-01&to=2026-12-02", { headers })),
    agentSave(post("/api/agent/day/save", {}, headers)),
    agentTransfer(post("/api/agent/day/transfer", {}, headers)),
    agentParse(post("/api/agent/day/parse", {}, headers)),
    agentRest(post("/api/agent/day/rest", {}, headers)),
    agentRemove(post("/api/agent/day/remove", {}, headers)),
    agentScore(post("/api/agent/score", {}, headers)),
    agentPr(post("/api/agent/pr", {}, headers)),
    agentPrs(request("/api/agent/prs", { headers })),
    agentPrGet(request("/api/agent/pr/1", { headers }), prContext("1")),
    agentPrPatch(send("PATCH", "/api/agent/pr/1", {}, headers), prContext("1")),
    agentPrDelete(send("DELETE", "/api/agent/pr/1", undefined, headers), prContext("1")),
    agentOpenApi(request("/api/agent/openapi.json", { headers })),
    agentAthletes(request("/api/agent/athletes", { headers })),
  ];
}

test("every agent route requires a token", async () => {
  const responses = await Promise.all(agentCalls({}));
  for (const response of responses) {
    const { status, cache, body } = await read(response);
    assert.equal(status, 401);
    assert.equal(body.ok, false);
    assert.equal(cache, "no-store");
  }
});

test("a wrong token is rejected", async () => {
  const responses = await Promise.all(agentCalls({ authorization: "Bearer nope" }));
  for (const response of responses) {
    const { status, body } = await read(response);
    assert.equal(status, 401);
    assert.equal(body.ok, false);
  }
});

test("the agent surface is unavailable when AGENT_API_TOKEN is unset", async () => {
  delete process.env.AGENT_API_TOKEN;
  try {
    const responses = await Promise.all(agentCalls({ authorization: `Bearer ${TOKEN}` }));
    for (const response of responses) {
      const { status, cache, body } = await read(response);
      assert.equal(status, 503);
      assert.equal(body.ok, false);
      assert.equal(cache, "no-store");
    }
  } finally {
    process.env.AGENT_API_TOKEN = TOKEN;
  }
});

test("GET /api/agent/day returns the draft with piece ids and day metadata", async () => {
  const seeded = seedDay("2026-12-01", "Draft day");
  const part = seeded.tracks[0]?.parts.find((item) => item.kind === "metcon");
  assert.ok(part);
  addScore("2026-12-01");

  const { status, cache, body } = await read(await agentDay(request("/api/agent/day?date=2026-12-01", { headers: AUTH })));
  assert.equal(status, 200);
  assert.equal(cache, "no-store");
  assert.equal(body.ok, true);
  assert.equal(body.date, "2026-12-01");
  assert.equal(body.status, "workout");
  assert.equal(body.title, "Draft day");
  assert.equal(body.scoreCount, 1);
  const draft = asRecord(body.draft);
  assert.equal(draft.title, "Draft day");
  const pieces = asArray(draft.pieces);
  assert.equal(pieces.length, 1);
  assert.equal(asRecord(pieces[0]).id, part.id);
});

test("GET /api/agent/day validates dates and reports a missing day", async () => {
  const invalid = await read(await agentDay(request("/api/agent/day?date=2026-02-30", { headers: AUTH })));
  assert.equal(invalid.status, 400);
  assert.equal(invalid.body.ok, false);

  const missing = await read(await agentDay(request("/api/agent/day?date=2026-12-31", { headers: AUTH })));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);
});

test("GET /api/agent/days lists a range and caps it at 62 days", async () => {
  seedDay("2026-02-01", "First");
  seedDay("2026-02-03", "Third");

  const listed = await read(
    await agentDays(request("/api/agent/days?from=2026-02-01&to=2026-02-05", { headers: AUTH })),
  );
  assert.equal(listed.status, 200);
  assert.equal(listed.body.ok, true);
  const days = asArray(listed.body.days).map(asRecord);
  assert.deepEqual(
    days.map((day) => day.date),
    ["2026-02-01", "2026-02-03"],
  );
  assert.equal(days[0].status, "workout");
  assert.equal(typeof days[0].scoreCount, "number");

  const boundary = await read(
    await agentDays(request("/api/agent/days?from=2026-01-01&to=2026-03-03", { headers: AUTH })),
  );
  assert.equal(boundary.status, 200);

  const tooWide = await read(
    await agentDays(request("/api/agent/days?from=2026-01-01&to=2026-03-04", { headers: AUTH })),
  );
  assert.equal(tooWide.status, 400);
  assert.equal(tooWide.body.ok, false);

  const reversed = await read(
    await agentDays(request("/api/agent/days?from=2026-02-05&to=2026-02-01", { headers: AUTH })),
  );
  assert.equal(reversed.status, 400);

  const invalid = await read(await agentDays(request("/api/agent/days?from=nope&to=2026-02-01", { headers: AUTH })));
  assert.equal(invalid.status, 400);
});

test("POST /api/agent/day/save writes an edited draft", async () => {
  seedDay("2026-12-02", "Original");
  const draft = draftFor("2026-12-02");
  draft.title = "Agent edit";

  const { status, cache, body } = await read(
    await agentSave(post("/api/agent/day/save", { date: "2026-12-02", draft })),
  );
  assert.equal(status, 200);
  assert.equal(cache, "no-store");
  assert.equal(body.ok, true);
  assert.equal(body.title, "Agent edit");
  assert.equal(getDay("2026-12-02")?.title, "Agent edit");
});

test("POST /api/agent/day/save requires confirmation before clearing scores", async () => {
  seedDay("2026-12-03", "Scored");
  addScore("2026-12-03");
  const draft = draftFor("2026-12-03");
  // Dropping the id makes the existing piece disappear, which clears its score.
  draft.pieces[0].id = undefined;

  const blocked = await read(
    await agentSave(post("/api/agent/day/save", { date: "2026-12-03", draft })),
  );
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.ok, false);
  assert.equal(blocked.body.code, "scores");
  assert.equal(blocked.body.count, 1);

  const confirmed = await read(
    await agentSave(post("/api/agent/day/save", { date: "2026-12-03", draft, confirmScores: true })),
  );
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.clearedScores, 1);
  const day = getDay("2026-12-03");
  assert.ok(day);
  assert.equal(getScores(day.id).length, 0);
});

test("POST /api/agent/day/transfer copies, moves, and respects its gates", async () => {
  seedDay("2026-12-04", "Copy me");
  const copied = await read(
    await agentTransfer(post("/api/agent/day/transfer", { from: "2026-12-04", to: "2026-12-05", mode: "copy" })),
  );
  assert.equal(copied.status, 200);
  assert.equal(copied.body.ok, true);
  assert.equal(getDay("2026-12-05")?.title, "Copy me");

  seedDay("2026-12-06", "Source");
  seedDay("2026-12-07", "Target");
  const exists = await read(
    await agentTransfer(post("/api/agent/day/transfer", { from: "2026-12-06", to: "2026-12-07", mode: "copy" })),
  );
  assert.equal(exists.status, 409);
  assert.equal(exists.body.code, "exists");
  const overwritten = await read(
    await agentTransfer(
      post("/api/agent/day/transfer", {
        from: "2026-12-06",
        to: "2026-12-07",
        mode: "copy",
        confirmOverwrite: true,
      }),
    ),
  );
  assert.equal(overwritten.status, 200);

  seedDay("2026-12-08", "Moving");
  addScore("2026-12-08");
  const sourceScores = await read(
    await agentTransfer(post("/api/agent/day/transfer", { from: "2026-12-08", to: "2026-12-09", mode: "move" })),
  );
  assert.equal(sourceScores.status, 409);
  assert.equal(sourceScores.body.code, "source-scores");
  assert.equal(sourceScores.body.count, 1);

  const missing = await read(
    await agentTransfer(post("/api/agent/day/transfer", { from: "2026-12-10", to: "2026-12-11", mode: "copy" })),
  );
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);
});

test("POST /api/agent/day/parse returns a draft", async () => {
  const { status, body } = await read(
    await agentParse(post("/api/agent/day/parse", { text: "AMRAP 20: 10 cal row, 20 air squats" })),
  );
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  const draft = asRecord(body.draft);
  assert.equal(asArray(draft.pieces).length, 1);

  const empty = await read(await agentParse(post("/api/agent/day/parse", { text: "  " })));
  assert.equal(empty.status, 400);
});

test("POST /api/agent/day/rest marks a rest day and gates scores", async () => {
  seedDay("2026-12-11", "Workout");
  const rested = await read(await agentRest(post("/api/agent/day/rest", { date: "2026-12-11" })));
  assert.equal(rested.status, 200);
  assert.equal(rested.body.ok, true);
  assert.equal(getDay("2026-12-11")?.status, "rest");
  assert.equal(getDay("2026-12-11")?.title, "Rest");

  seedDay("2026-12-12", "Scored rest");
  addScore("2026-12-12");
  const blocked = await read(await agentRest(post("/api/agent/day/rest", { date: "2026-12-12" })));
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "scores");
  assert.equal(blocked.body.count, 1);
  const confirmed = await read(
    await agentRest(post("/api/agent/day/rest", { date: "2026-12-12", confirmScores: true })),
  );
  assert.equal(confirmed.status, 200);
  assert.equal(getDay("2026-12-12")?.status, "rest");

  const invalid = await read(await agentRest(post("/api/agent/day/rest", { date: "nope" })));
  assert.equal(invalid.status, 400);
});

test("POST /api/agent/day/remove deletes a day and gates scores", async () => {
  const missing = await read(await agentRemove(post("/api/agent/day/remove", { date: "2026-12-20" })));
  assert.equal(missing.status, 404);
  assert.equal(missing.body.ok, false);

  seedDay("2026-12-21", "Delete me");
  addScore("2026-12-21");
  const blocked = await read(await agentRemove(post("/api/agent/day/remove", { date: "2026-12-21" })));
  assert.equal(blocked.status, 409);
  assert.equal(blocked.body.code, "scores");
  const confirmed = await read(
    await agentRemove(post("/api/agent/day/remove", { date: "2026-12-21", confirmScores: true })),
  );
  assert.equal(confirmed.status, 200);
  assert.equal(getDay("2026-12-21"), null);

  seedDay("2026-12-22", "Delete clean");
  const clean = await read(await agentRemove(post("/api/agent/day/remove", { date: "2026-12-22" })));
  assert.equal(clean.status, 200);
  assert.equal(getDay("2026-12-22"), null);

  const invalid = await read(await agentRemove(post("/api/agent/day/remove", { date: "nope" })));
  assert.equal(invalid.status, 400);
});

test("agent score and PR routes write records, and athletes can be listed", async () => {
  const listed = await read(await agentAthletes(request("/api/agent/athletes", { headers: AUTH })));
  assert.equal(listed.status, 200);
  assert.ok(asArray(listed.body.athletes).some((entry) => asRecord(entry).slug === MEMBER));

  const seeded = seedDay("2026-12-13", "Scored day");
  const part = seeded.tracks[0]?.parts.find((item) => item.kind === "metcon");
  assert.ok(part);
  const scored = await read(
    await agentScore(
      post("/api/agent/score", {
        athlete: MEMBER,
        partId: part.id,
        scoreType: "time",
        minutes: 9,
        seconds: 15,
      }),
    ),
  );
  assert.equal(scored.status, 200);
  assert.equal(scored.body.ok, true);
  assert.equal(scored.body.display, "9:15");
  const scoredDay = getDay("2026-12-13");
  assert.ok(scoredDay);
  assert.equal(getScores(scoredDay.id).length, 1);

  const pr = await read(
    await agentPr(
      post("/api/agent/pr", {
        athlete: MEMBER,
        movement: "back_squat",
        date: "2026-12-13",
        value: 225,
        unit: "lb",
      }),
    ),
  );
  assert.equal(pr.status, 200);
  assert.equal(pr.body.ok, true);
  assert.equal(pr.body.unit, "lb");
  assert.ok(listPrs().some((entry) => entry.athleteSlug === MEMBER && entry.movementSlug === "back_squat"));

  const badScore = await read(
    await agentScore(post("/api/agent/score", { athlete: MEMBER, partId: part.id, scoreType: "time" })),
  );
  assert.equal(badScore.status, 400);
});

test("agent PR CRUD reads, updates, and deletes a PR", async () => {
  const created = await read(
    await agentPr(
      post("/api/agent/pr", {
        athlete: MEMBER,
        movement: "deadlift",
        date: "2026-12-13",
        value: 315,
        unit: "lb",
        notes: "old",
      }),
    ),
  );
  assert.equal(created.status, 200);
  const createdId = asRecord(created.body.pr).id;
  assert.equal(typeof createdId, "number");
  const id = createdId as number;

  const listed = await read(
    await agentPrs(request(`/api/agent/prs?athlete=${MEMBER}&movement=deadlift`, { headers: AUTH })),
  );
  assert.equal(listed.status, 200);
  assert.ok(asArray(listed.body.prs).some((entry) => asRecord(entry).id === id));

  const one = await read(await agentPrGet(request(`/api/agent/pr/${id}`, { headers: AUTH }), prContext(String(id))));
  assert.equal(one.status, 200);
  assert.equal(asRecord(one.body.pr).display, "315 lb");

  const patchedNotes = await read(
    await agentPrPatch(
      send("PATCH", `/api/agent/pr/${id}`, { date: "2026-12-14", notes: "fixed" }),
      prContext(String(id)),
    ),
  );
  assert.equal(patchedNotes.status, 200);
  const noted = asRecord(patchedNotes.body.pr);
  assert.equal(noted.date, "2026-12-14");
  assert.equal(noted.notes, "fixed");
  assert.equal(noted.display, "315 lb");

  const patchedValue = await read(
    await agentPrPatch(
      send("PATCH", `/api/agent/pr/${id}`, { value: 325, unit: "lb" }),
      prContext(String(id)),
    ),
  );
  assert.equal(patchedValue.status, 200);
  const updated = asRecord(patchedValue.body.pr);
  assert.equal(updated.display, "325 lb");
  assert.equal(updated.value, 325);

  const noScoreMovementChange = await read(
    await agentPrPatch(send("PATCH", `/api/agent/pr/${id}`, { movement: "back_squat" }), prContext(String(id))),
  );
  assert.equal(noScoreMovementChange.status, 400);

  const scoredMovementChange = await read(
    await agentPrPatch(
      send("PATCH", `/api/agent/pr/${id}`, { movement: "back_squat", value: 225 }),
      prContext(String(id)),
    ),
  );
  assert.equal(scoredMovementChange.status, 200);
  assert.equal(asRecord(scoredMovementChange.body.pr).movementSlug, "back_squat");

  const badType = await read(
    await agentPrPatch(send("PATCH", `/api/agent/pr/${id}`, { value: "325" }), prContext(String(id))),
  );
  assert.equal(badType.status, 400);

  const invalidId = await read(await agentPrGet(request("/api/agent/pr/abc", { headers: AUTH }), prContext("abc")));
  assert.equal(invalidId.status, 400);
  const missing = await read(await agentPrGet(request("/api/agent/pr/999999", { headers: AUTH }), prContext("999999")));
  assert.equal(missing.status, 404);

  const deleted = await read(
    await agentPrDelete(send("DELETE", `/api/agent/pr/${id}`, undefined, AUTH), prContext(String(id))),
  );
  assert.equal(deleted.status, 200);
  assert.equal(getPr(id), null);
  const deletedAgain = await read(
    await agentPrDelete(send("DELETE", `/api/agent/pr/${id}`, undefined, AUTH), prContext(String(id))),
  );
  assert.equal(deletedAgain.status, 404);
});

test("the OpenAPI document covers every agent route and matches the served copy", async () => {
  const { status, body } = await read(await agentOpenApi(request("/api/agent/openapi.json", { headers: AUTH })));
  assert.equal(status, 200);
  assert.deepEqual(body, agentOpenApiSpec);

  const paths = Object.keys((agentOpenApiSpec as { paths: Record<string, unknown> }).paths);
  const expected = [
    "/api/agent/day",
    "/api/agent/days",
    "/api/agent/day/save",
    "/api/agent/day/transfer",
    "/api/agent/day/parse",
    "/api/agent/day/rest",
    "/api/agent/day/remove",
    "/api/agent/score",
    "/api/agent/pr",
    "/api/agent/prs",
    "/api/agent/pr/{id}",
    "/api/agent/athletes",
    "/api/agent/openapi.json",
  ];
  for (const path of expected) assert.ok(paths.includes(path), `missing ${path}`);

  const scheme = (agentOpenApiSpec as { components: { securitySchemes: { bearerAuth: { scheme: string } } } })
    .components.securitySchemes.bearerAuth;
  assert.equal(scheme.scheme, "bearer");
});

test("the public agent docs are served as app routes", async () => {
  const spec = await read(await publicAgentOpenApi());
  assert.equal(spec.status, 200);
  assert.equal(spec.cache, "no-store");
  assert.deepEqual(spec.body, agentOpenApiSpec);

  const llms = await publicLlms();
  assert.equal(llms.status, 200);
  assert.equal(llms.headers.get("content-type"), "text/plain; charset=utf-8");
  assert.equal(llms.headers.get("cache-control"), "no-store");
  assert.equal(await llms.text(), AGENT_LLMS_TEXT);
});

test("the existing day API still works without a token", async () => {
  seedDay("2026-12-14", "Public save");
  const draft = draftFor("2026-12-14");
  draft.title = "Public edit";
  const saved = await read(await publicSave(post("/api/day/save", { date: "2026-12-14", draft }, {})));
  assert.equal(saved.status, 200);
  assert.equal(saved.body.ok, true);
  assert.equal(getDay("2026-12-14")?.title, "Public edit");

  const parsed = await read(
    await publicParse(post("/api/day/parse", { text: "AMRAP 20: 10 cal row, 20 air squats" }, {})),
  );
  assert.equal(parsed.status, 200);
  assert.equal(parsed.body.ok, true);

  seedDay("2026-12-15", "Public transfer");
  const transferred = await read(
    await publicTransfer(post("/api/day/transfer", { from: "2026-12-15", to: "2026-12-16", mode: "copy" }, {})),
  );
  assert.equal(transferred.status, 200);
  assert.equal(transferred.body.ok, true);
  assert.equal(getDay("2026-12-16")?.title, "Public transfer");
});
