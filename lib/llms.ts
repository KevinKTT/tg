export const AGENT_LLMS_TEXT = `# tg Agent API

Base URL: same host as this file (for example http://localhost:3000).

Machine-readable contract: /agent-openapi.json (public) or /api/agent/openapi.json (bearer token required).

Authentication
- Send: Authorization: Bearer $AGENT_API_TOKEN
- If AGENT_API_TOKEN is unset or empty, every /api/agent/* route returns 503.
- A missing or wrong token returns 401.
- The browser UI and /api/day/* remain unauthenticated and network-bound.

Rules that matter
- Dates are YYYY-MM-DD.
- GET /api/agent/day returns a draft with each piece's id. Send those ids back to /api/agent/day/save; removing an id deletes that piece and clears its scores.
- A destructive write returns 409 with a code before it clears data. Repeat the call with the matching confirm flag:
  - day/save, day/rest, day/remove: {"confirmScores": true} when code is "scores"
  - day/transfer: {"confirmOverwrite": true} when code is "exists"
  - day/transfer move: {"confirmSourceScores": true} when code is "source-scores"
- GET /api/agent/days is inclusive and capped at 62 days.
- Get athlete slugs from GET /api/agent/athletes before writing scores or PRs.
- Responses are JSON starting with {"ok": boolean} and are never cached.

Endpoints
- GET    /api/agent/day?date=YYYY-MM-DD
- GET    /api/agent/days?from=YYYY-MM-DD&to=YYYY-MM-DD
- POST   /api/agent/day/save            {date, draft, confirmScores?}
- POST   /api/agent/day/transfer        {from, to, mode: "copy"|"move", confirmOverwrite?, confirmSourceScores?}
- POST   /api/agent/day/parse           {text}
- POST   /api/agent/day/rest            {date, confirmScores?}
- POST   /api/agent/day/remove          {date, confirmScores?}
- GET    /api/agent/athletes
- POST   /api/agent/score               {athlete, partId, scoreType, minutes?, seconds?, reps?, rounds?, load?, unit?, notes?}
- GET    /api/agent/prs?athlete=&movement=&limit=
- GET    /api/agent/pr/{id}
- POST   /api/agent/pr                  {athlete, movement, date?, unit?, value?, minutes?, seconds?, rounds?, reps?, notes?}
- PATCH  /api/agent/pr/{id}             same fields as create, all optional
- DELETE /api/agent/pr/{id}

PR update notes
- Supplying a scoring field recomputes value/unit/display for the movement's score kind.
- Without a scoring field the stored score is kept, and movement cannot change.
- Use PATCH for updates; POST always creates a new PR.

Full recipes and examples: /docs/AGENT_API.md in the repository, and the OpenAPI document above.
`;
