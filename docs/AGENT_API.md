# tg Agent API cookbook

Machine-readable contract: [`lib/agent-openapi.json`](../lib/agent-openapi.json), served at `/agent-openapi.json` (public on the tailnet) and `/api/agent/openapi.json` (bearer token required). A short entry point for agents is [`lib/llms.ts`](../lib/llms.ts), served at `/llms.txt`.

All examples use:

```bash
TG_URL=http://localhost:3000
AGENT_API_TOKEN=<your token>
```

## Authentication and errors

```bash
Authorization: Bearer $AGENT_API_TOKEN
```

- `AGENT_API_TOKEN` unset or empty → every `/api/agent/*` route returns `503`.
- Missing or wrong token → `401`.
- The browser UI and `/api/day/*` remain unauthenticated and network-bound.
- Every response is JSON starting with `{ "ok": boolean }` and is never cached.

Conflict responses carry a `code`:

| Call | Code | Repeat with |
| --- | --- | --- |
| `day/save` | `scores` | `"confirmScores": true` |
| `day/rest` | `scores` | `"confirmScores": true` |
| `day/remove` | `scores` | `"confirmScores": true` |
| `day/transfer` when the target exists | `exists` | `"confirmOverwrite": true` |
| `day/transfer` move that deletes source scores | `source-scores` | `"confirmSourceScores": true` |

A `scores` conflict includes `count`, the number of scores that would be deleted.

## Read a day

```bash
curl -s -H "Authorization: Bearer $AGENT_API_TOKEN" \
  "$TG_URL/api/agent/day?date=2026-12-09"
```

The response includes `date`, `status` (`workout` or `rest`), `title`, `scoreCount`, and a `draft`. Every hero piece in `draft.pieces` has an `id` when it already exists.

## Edit one piece without clearing scores

1. Read the day.
2. Change only the fields you mean to change.
3. Keep the existing piece `id`.
4. Save the whole draft.

```bash
# Save the draft you got back, with its piece ids intact.
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "date": "2026-12-09",
    "draft": {
      "title": "Garage workout",
      "stimulus": "Short and sharp.",
      "warmup": ["5 min Bike"],
      "prep": [],
      "cooldown": ["3 min walk"],
      "pieces": [
        {
          "id": 42,
          "kind": "metcon",
          "name": "Workout",
          "scheme": { "type": "amrap", "minutes": 12 },
          "movements": [{ "id": "air-squat", "dose": { "reps": 20 } }]
        }
      ]
    }
  }' \
  "$TG_URL/api/agent/day/save"
```

Dropping the `id` creates a new piece and deletes the old one, which clears the old piece's scores and returns `409` unless `confirmScores` is true. Changing a piece's scheme to a different score type has the same effect.

## Parse text, then save it

```bash
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"text":"AMRAP 20: 10 cal row, 20 air squats"}' \
  "$TG_URL/api/agent/day/parse"
```

The response is `{ "ok": true, "draft": { ... }, "warnings": [] }`. Send `draft` to `/api/agent/day/save` with the target `date`.

## List days

```bash
curl -s -H "Authorization: Bearer $AGENT_API_TOKEN" \
  "$TG_URL/api/agent/days?from=2026-12-01&to=2026-12-31"
```

The range is inclusive and capped at 62 days.

## Copy or move a day

```bash
# Copy
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"from":"2026-12-09","to":"2026-12-10","mode":"copy"}' \
  "$TG_URL/api/agent/day/transfer"

# Move, accepting that the source scores will be deleted
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"from":"2026-12-09","to":"2026-12-10","mode":"move","confirmSourceScores":true}' \
  "$TG_URL/api/agent/day/transfer"
```

If the target date already has a day, add `"confirmOverwrite": true` after reading the `409` `exists` response.

## Rest day or delete

```bash
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"date":"2026-12-09"}' \
  "$TG_URL/api/agent/day/rest"

curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"date":"2026-12-09"}' \
  "$TG_URL/api/agent/day/remove"
```

Both return `409` with code `scores` when the day has logged scores. Repeat with `"confirmScores": true`.

## Scores

Look up athlete slugs first:

```bash
curl -s -H "Authorization: Bearer $AGENT_API_TOKEN" \
  "$TG_URL/api/agent/athletes"
```

Write a score. `partId` is the piece `id` from the day draft.

```bash
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"athlete":"katie","partId":42,"scoreType":"time","minutes":9,"seconds":15}' \
  "$TG_URL/api/agent/score"
```

The pair `(partId, athlete)` is unique, so posting again updates that athlete's score for that piece.

| Score type | Fields |
| --- | --- |
| `time` | `minutes`, `seconds` |
| `reps` | `reps` |
| `rounds_reps` | `rounds`, `reps` |
| `load` | `load`, `unit` (`lb` or `kg`) |
| `done` | none |

## PRs

### Create

```bash
curl -s -X POST -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"athlete":"katie","movement":"back_squat","date":"2026-12-09","value":225,"unit":"lb"}' \
  "$TG_URL/api/agent/pr"
```

### List

```bash
curl -s -H "Authorization: Bearer $AGENT_API_TOKEN" \
  "$TG_URL/api/agent/prs?athlete=katie&movement=back_squat"
```

Optional filters are `athlete`, `movement`, and `limit` (default 200, max 500). Results are newest first.

### Read one

```bash
curl -s -H "Authorization: Bearer $AGENT_API_TOKEN" \
  "$TG_URL/api/agent/pr/17"
```

### Update

Use `PATCH`. Send only the fields you want to change.

```bash
# Fix the date and notes without touching the score
curl -s -X PATCH -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"date":"2026-12-10","notes":"re-tested"}' \
  "$TG_URL/api/agent/pr/17"

# Change the value; the server recomputes value, unit, and display
curl -s -X PATCH -H "Authorization: Bearer $AGENT_API_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"value":235,"unit":"lb"}' \
  "$TG_URL/api/agent/pr/17"
```

Rules:

- Supplying a scoring field (`value`, `minutes`, `seconds`, `rounds`, or `reps`) recomputes the stored score with the same rules as create.
- Without a scoring field, the stored score is preserved.
- Without a scoring field, `movement` cannot change, because the new movement may use a different score kind.

### Delete

```bash
curl -s -X DELETE -H "Authorization: Bearer $AGENT_API_TOKEN" \
  "$TG_URL/api/agent/pr/17"
```

## Common mistakes

- Sending a date like `12/09/2026` or `2026-12-9`; use `YYYY-MM-DD`.
- Saving a draft without the existing piece `id`s and then wondering why scores disappeared.
- Ignoring a `409` and retrying without the matching confirm flag.
- Using `POST /api/agent/pr` to change a PR; that always creates a new row. Use `PATCH /api/agent/pr/{id}`.
- Using a movement slug with spaces or dashes when the catalog uses underscores, for example `back_squat`.
- Requesting more than 62 days from `/api/agent/days`.
