Hono 5 is out. Please move this repository to it.

- The root and all packages are developed and tested with Hono 5: `"hono": "^5.0.5"` in the `devDependencies`, and the lockfile to match. The `deno.json` files stay as they are, they are a separate step.
- The packages keep working with Hono 4. The `peerDependencies` on `hono` stay as they are, and the same source has to do the same with both versions: people update Hono and our packages at different times.
- What our packages do does not change, also where Hono itself does something else now. The existing tests describe a good part of it, so adapt a test only where it is about Hono and not about our package (Hono 5 handles thrown values that are no `Error` by itself, for example). Two things that they do not say clearly: the route in the spans of `otel` and in the metrics of `otel` and `prometheus` is the route of the handler that answered the request, or of the middleware, if one answered before the handler. And `bun-compress` leaves the answers to `HEAD` requests alone.
- `pnpm test --run` and `pnpm typecheck` pass, the examples included. Functions of Hono that are only deprecated can stay when their replacement does not exist in Hono 4.
- The examples in the Readmes work with Hono 5.
- Add a changeset for the packages whose published code changes.

The migration guide of Hono is `docs/MIGRATION.md` in https://github.com/honojs/hono, the part "v4.13.x to v5.0.0".

The dependencies are installed. pnpm refuses versions that are only hours old; `--config.minimumReleaseAge=0` gets around that if you need it.
