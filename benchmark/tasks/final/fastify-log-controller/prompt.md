Fastify lets applications take over its own log lines with a `LogController` (`lib/log-controller.js`). Some internal log lines do not go through it: they call `log.warn()`, `log.error()` and so on directly. An application whose logger is not pino, and which therefore overrides the controller, cannot do anything about those lines.

Please move all remaining internal log lines into the controller, so that no file in `lib/` and `fastify.js` logs around it. This is a refactoring: with the default controller every line keeps its level, its arguments and its moment.

The new methods, all of which an application can override:

| Method | The line it takes over | Level |
| --- | --- | --- |
| `onRequestAbortError(error, request, reply, metadata)` | an `onRequestAbort` hook failed | error |
| `replyAlreadySent(error, request, reply, metadata)` | `reply.send()` was called twice | warn |
| `headersAlreadySent(error, request, reply, metadata)` | writing the head failed because it was sent: "... did you forget to "return reply" in ..." | warn |
| `replyThenRejection(error, request, reply, metadata)` | "unhandled rejection on reply.then", without a reject callback | warn |
| `streamHeadersAlreadySent(request, reply, metadata)` | a stream (Node or web) is sent after `res.writeHead` | warn |
| `streamPayloadNotClosable(request, reply, metadata)` | "stream payload does not end properly" | warn |
| `trailerError(error, request, reply, { trailerName })` | a trailer function failed; `trailerName` as it is stored, in lower case | debug |
| `notFoundInNotFoundHandler(request, reply, metadata)` | `callNotFound()` inside a 404 handler | warn |
| `fourOhFourFallback(request, reply, { router })` | the fallback of the 404 router was reached; both lines, `router` is the 404 router | warn |
| `promiseRejectedAfterSent(error, request, reply, metadata)` | "Promise errored, but reply.sent = true was set" | error |
| `headStreamError(error, request, reply, metadata)` | "Error on Stream found for HEAD route", for Node and web streams | error |
| `onListenHookError(logger, server, error)` | an `onListen` hook failed | error |
| `clientError(logger, server, error, label)` | the default `clientErrorHandler`: `label` is `'timeout'`, `'header_overflow'` or `'error'` | trace |
| `serverListening(logger, server, address, listenTextResolver)` | "Server listening at ...", once for each address; the default calls `listenTextResolver(address)` for the text | info |

- `metadata` is optional and unused where the table names no fields.
- The default methods write to `reply.log` (`fourOhFourFallback` to `request.log`), the last three to the `logger` they are given, which is the logger of the server.
- `disableRequestLogging` did not silence these lines before and does not now.
- The controller in use is the one of the server that the route belongs to, `server[kLogController]`, as for the methods that exist already.
- Add the methods to the types in `types/logger.d.ts` (`metadata` required for `trailerError` and `fourOhFourFallback`, `label` only the three values) and describe them in `docs/Reference/Server.md`, where the other methods are.

Unit tests that build a `Reply` from a made-up request without a server may need one now.

The dependencies are installed. `npm run unit` runs the tests, `npm run test:types` those of the types, `npm run lint` the linter.
