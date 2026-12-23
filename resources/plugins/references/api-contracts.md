# API contract conventions (cosmo-api)

## Files

```
contracts/<name>.yaml            OpenAPI 3.1 – one per HTTP API (one API container of the C4 container diagram)
contracts/<name>.asyncapi.yaml   AsyncAPI 3.0 – WebSocket, SSE or broker messages of the same system
```

`<name>` is the API or container name in kebab-case (`billing-api`). The Plan's "API contracts" step
writes `contracts/openapi.yaml` and `contracts/asyncapi.yaml`; keep using those names when they
exist. A project that already keeps specs elsewhere (`api/openapi.yaml`, `swagger.json`) keeps
them there: never move them, name them in `x-cosmo-source.from`.

## Cosmo extensions

| where | key | required | value |
|---|---|---|---|
| every operation | `x-cosmo-requirements` | yes | `[R-012, R-003]` – ids from `.cosmo/requirements.json` (`SEC-n` from `docs/security.md`) |
| every operation | `x-cosmo-diagram` | when diagrams exist | `[containers#Api, checkout-sequence#Api]` – `<diagram file stem>#<node id>` |
| every operation | `x-cosmo-code` | when code exists | `['src/routes/orders.ts:42']` – where the route is registered |
| operation | `x-cosmo-error-format` | exception only | `rfc6749` (OAuth token endpoint) – its errors are not problem+json |
| document root | `x-cosmo-source` | yes | `mode: designed \| extracted`, `extracted: 'YYYY-MM-DD'`, `code: [dirs]`, `from: [files]` |

OpenAPI operations are `paths.<path>.<method>`; AsyncAPI 3 operations are `operations.<id>`
(`action: receive` = the application receives the message, `send` = it sends it).

## Error bodies

Unless `docs/design-principles.md` states another team rule, every 4xx/5xx response is RFC 9457
problem details:

- media type `application/problem+json`;
- schema `components.schemas.Problem` with `required: [type, title, status]`, optional `detail`,
  `instance`, plus extension members the project uses (`request_id`, `errors[]` with
  `{field, reason}` for validation);
- `type` is `about:blank` or `https://<product domain>/problems/<code>`; problem-specific data goes
  into extension members, never into `detail` text;
- responses reuse `components.responses.Problem` (and `ValidationProblem`, `RateLimited` with
  `Retry-After`) instead of repeating the body.

## Versioning and breaking changes

`info.version` is semantic (`MAJOR.MINOR.PATCH`). Breaking: removing an operation, method or channel
message; adding a required request field; removing a response field; changing a type; narrowing an
enum; adding an auth requirement. A breaking change bumps MAJOR, is listed in your report and, when
the Manifest has "Stable API contract" (P-API-VER) as Required, needs the user's approval first
(`cosmo ask --approval --wait`). Adding optional fields or new operations is MINOR.

## Style

- Block YAML for `paths`, operations and their `x-cosmo-*` keys; flow style is fine for leaf values.
- Quote strings with `,`, `:` or `#` in flow mappings; OpenAPI 3.1 has no `nullable` – use
  `type: [string, 'null']`.
- Declare every tag at the top (`tags:`), give `info.contact`, reuse `components`.
- Never put secrets or real personal data in examples.

## Validation

Use a validator that is already installed or reachable, for example
`npx --yes @stoplight/spectral-cli@6 lint contracts/*.yaml` or `npx @redocly/cli lint`. Say which one
ran; if none could run, say so. Then check by hand that every operation has `x-cosmo-requirements`
with ids that exist, and that the routes in the code and the contract agree.
