import { redact, safeErrorMessage } from "./redact"

/**
 * Structured logging with a correlation context (requirement 28).
 *
 * Every line is one JSON object carrying the ids that stitch a request or a job
 * together — `requestId`, `correlationId`, and where relevant the workspace,
 * store, payment or operation — so a payment can be followed from the webhook
 * through the outbox to the conversion delivery.
 *
 * Fields are redacted on the way out rather than at the call site, so a caller
 * cannot leak a token by logging an object it did not inspect.
 */

export type LogContext = {
  /** The component emitting the line, e.g. "payments.webhook". */
  component: string
  requestId?: string
  correlationId?: string
  workspaceId?: string
  storeId?: string
  paymentId?: string
  operationId?: string
}

export type LogFields = Record<string, unknown>

export type Logger = {
  debug: (message: string, fields?: LogFields) => void
  info: (message: string, fields?: LogFields) => void
  warn: (message: string, fields?: LogFields) => void
  error: (message: string, fields?: LogFields) => void
  /** A line for a failure, with the error's message attached safely. */
  failure: (message: string, error: unknown, fields?: LogFields) => void
  /** A logger with more context, for work that narrows to one entity. */
  with: (context: Partial<LogContext>) => Logger
}

/** A new id for a request or job that has none. */
export function newRequestId(): string {
  return crypto.randomUUID()
}

function serialise(
  level: string,
  context: LogContext,
  message: string,
  fields?: LogFields
): string {
  const line: Record<string, unknown> = {
    level,
    time: new Date().toISOString(),
    ...context,
    message,
  }

  if (fields) {
    // Redacted wholesale, so a nested object is filtered as well as the top
    // level.
    Object.assign(line, redact(fields) as Record<string, unknown>)
  }

  try {
    return JSON.stringify(line)
  } catch {
    // A circular or unserialisable field must not lose the line entirely.
    return JSON.stringify({ level, time: line.time, component: context.component, message })
  }
}

export function createLogger(context: LogContext): Logger {
  function emit(level: string, message: string, fields?: LogFields): void {
    const line = serialise(level, context, message, fields)

    if (level === "error") {
      console.error(line)
    } else if (level === "warn") {
      console.warn(line)
    } else {
      console.log(line)
    }
  }

  return {
    debug: (message, fields) => emit("debug", message, fields),
    info: (message, fields) => emit("info", message, fields),
    warn: (message, fields) => emit("warn", message, fields),
    error: (message, fields) => emit("error", message, fields),
    failure: (message, error, fields) =>
      emit("error", message, { ...fields, error: safeErrorMessage(error) }),
    with: (extra) => createLogger({ ...context, ...extra }),
  }
}
