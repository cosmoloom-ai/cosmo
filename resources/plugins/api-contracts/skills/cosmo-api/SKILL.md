---
name: cosmo-api
description: Write and maintain API contracts in contracts/ (OpenAPI 3.1 for HTTP, AsyncAPI 3 for events and WebSockets), designed from the requirements or extracted from existing routers, each operation linked to its requirement ids. Use when the user asks for an API design, an OpenAPI or AsyncAPI spec, or endpoint documentation.
references: api-contracts
metadata:
  short-description: write or change an API contract (OpenAPI, AsyncAPI)
---

# cosmo-api

Output: `contracts/<name>.yaml` (OpenAPI 3.1) and `contracts/<name>.asyncapi.yaml` (AsyncAPI 3.0).
Read `references/api-contracts.md` (layout, `x-cosmo-*` extensions, error bodies, versioning,
style) before writing.

Two modes; take it from the user's words, otherwise: code with routes and no contract →
**extract**; no code → **design**; both → update the contract and report the drift.

## Read first

1. `.cosmo/intent.md`, `.cosmo/requirements.json` (ids, acceptance criteria), `docs/architecture.md`
   (API style, auth, decisions), `docs/design-principles.md` (team rules for errors, pagination,
   versioning), `docs/security.md`, `docs/data-model.md`, and the Manifest (`.cosmo/manifest.md`:
   is "Stable API contract" Required?).
2. Diagrams, when they exist: the C4 container diagram (one contract per API container), the ER
   diagram (resources and fields), sequence diagrams (which calls reach the API).
3. Existing contracts in `contracts/` and hand-written specs elsewhere
   (`**/openapi.{yaml,yml,json}`, `**/swagger.*`).

## Design from requirements

1. Pick the requirements an API serves and group them into resources (usually an ER entity or a
   process).
2. **Operations:** from the sequence diagrams when they exist — every message into the API is an
   operation, its reply the success response, error branches the problem responses; otherwise
   from the acceptance criteria. `operationId` after the action (`createOrder`);
   `x-cosmo-requirements` with the ids it fulfils — never an id that does not exist.
3. **Schemas** mirror the data model: `required` from non-null columns, formats (`uuid`,
   `date-time`, `email`); never expose secret columns; mark personal data in `description`;
   separate create / update request schemas from the read schema.
4. **Cross-cutting rules**, only where requirements or team rules ask: error bodies (reference),
   security schemes, pagination, `ETag` / `If-Match`, `Idempotency-Key` for retried POSTs, rate
   limits (`429` + `Retry-After`).
5. Events, WebSocket frames and queue messages go into the AsyncAPI file: one channel per address,
   one operation per direction, payload schemas, the same `x-cosmo-*` keys.
6. `x-cosmo-source: { mode: designed }` and `info.version: 0.1.0` for a new contract.

## Extract from existing code

1. **Route inventory:** find the routes — Go `net/http` patterns and chi / gin / echo, Express,
   NestJS controllers, FastAPI decorators, axum / actix routers, Spring controllers. Complete
   prefixes and dynamically built paths by reading where routers are mounted.
2. For each route read the handler: parameters, the decoded request type, status codes and bodies,
   the error helper, and the middleware in front (auth, rate limit, body limit).
3. A hand-written spec in the repo is the best source for shapes and wording: reuse it, do not
   move it, list it in `x-cosmo-source.from`, and make the contract agree with the **code** where
   they differ (say which).
4. `x-cosmo-code` = where the route is registered (`file:line`). Requirements = the ids whose text
   names the behaviour; if none fits, do not invent one — list the endpoint as "no requirement".
5. `x-cosmo-source: { mode: extracted, extracted: '<today>', code: [<folders>], from: [...] }`.
6. When the user started this skill directly, show the operation list (method, path,
   requirements) with `cosmo ask --wait` before writing; a Cosmo task asking for the contract is
   the confirmation.

## Validate

Run a validator that is available (reference → Validation), fix every error, and check by hand
that the requirement ids exist and the code routes and contract operations agree.

## Updating and breaking changes

Keep `operationId`s, schema names and order stable. Compare with the committed version
(`git show HEAD:contracts/<file>`), list every breaking change, bump MAJOR for breaking and MINOR
for additive changes. A breaking change needs the user's approval first when the Manifest marks
"Stable API contract" Required. Never drop an operation that still exists in code.

## Report

With `cosmo done`: files written, operations per file, requirement coverage (requirements with no
operation, endpoints with no requirement), validation result, breaking changes and the version
bump, and anything unresolved.
