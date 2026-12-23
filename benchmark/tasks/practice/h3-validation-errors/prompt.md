The validation utilities of h3 (`readValidatedBody`, `getValidatedQuery`, `getValidatedRouterParams`, `getValidatedCookies`, `defineValidatedHandler`, `defineRoute`) take an `onError` function that returns the details of the error to send. Much of what it returns gets lost. Please fix this:

1. `data`, `body` and `headers` returned by `onError` reach the client: `data` under the `data` key instead of the default one with the issues, the properties of `body` at the top level of the response. This holds for every `data` except `undefined`, also for `null`, `false`, `0` and `""`. Without `data` the default stays as it is.
2. The deprecated `statusCode` and `statusMessage` returned by `onError` work like `status` and `statusText`.
3. With `defineValidatedHandler` and `defineRoute`, `onError` gets the part of the request that failed as `_source` (`"body"`, `"headers"`, `"query"`). A schema whose own result happens to have a `_source` must not be able to change it.
4. Nothing may leak from errors: when a validation function throws an ordinary error, or `onError` returns an instance of `Error` instead of plain details, its `data`, `body` and `statusCode` are not sent. The client gets `data: { message: "Validation failed" }`, and the status is 400 unless the error has a `status`. As now, a thrown error keeps its `message`, `status`, `statusText` and `headers`, and an `HTTPError` is used unchanged.
5. For a validation function (instead of a schema) `onError` already gets the failed result with one issue, "Validation failed", when the function returns `false`. The types do not know this: `onError: ({ issues }) => ...` must type-check there too, for all four standalone utilities.
6. Something related in the handling of errors: when a handler throws an unhandled error and the `onError` hook of the app returns nothing, the error is logged twice with `console.error`. It should be logged once, with the same `HTTPError` that the hook gets. The response stays as it is.

Describe custom validation errors in `docs/4.examples/validate-data.md`.

The dependencies are installed. `pnpm vitest --run` runs the tests with the type tests, `pnpm typecheck` checks all types.
