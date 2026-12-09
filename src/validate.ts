import { InvalidJobError } from "./errors.js";

const MAX_QUEUE_NAME_LENGTH = 255;
// The largest value a PostgreSQL `integer` can hold.
const MAX_INTEGER = 2_147_483_647;
// PostgreSQL cannot store a null character or half of a surrogate pair.
const UNSTORABLE_CHARACTER = /[\0\p{Surrogate}]/u;

// The parameters are `unknown` where JavaScript callers could pass another type.

// Checks a short text that identifies something, like a queue name or a unique key.
function assertIdentifier(label: string, value: unknown): void {
  if (typeof value !== "string") {
    throw new InvalidJobError(`${label} must be a string, got ${typeof value}`);
  }
  if (value.trim() === "") {
    throw new InvalidJobError(`${label} must not be empty or only whitespace`);
  }
  if (value.length > MAX_QUEUE_NAME_LENGTH) {
    throw new InvalidJobError(
      `${label} must be at most ${String(MAX_QUEUE_NAME_LENGTH)} characters, got ${String(value.length)}`,
    );
  }
  if (UNSTORABLE_CHARACTER.test(value)) {
    throw new InvalidJobError(`${label} must not contain null characters or unpaired surrogates`);
  }
}

export function assertQueueName(name: unknown): void {
  assertIdentifier("Queue name", name);
}

/** The key is optional, so `undefined` is fine. Anything else must be a valid text. */
export function assertUniqueKey(uniqueKey: unknown): void {
  if (uniqueKey !== undefined) assertIdentifier("uniqueKey", uniqueKey);
}

export function assertOptions(options: unknown): void {
  if (typeof options !== "object" || options === null) {
    throw new InvalidJobError("Options must be an object");
  }
}

export function assertPositiveInteger(label: string, value: unknown): void {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1 || value > MAX_INTEGER) {
    throw new InvalidJobError(
      `${label} must be an integer from 1 to ${String(MAX_INTEGER)}, got ${String(value)}`,
    );
  }
}

export function assertFunction(label: string, value: unknown): void {
  if (typeof value !== "function") {
    throw new InvalidJobError(`${label} must be a function, got ${typeof value}`);
  }
}

export function assertQueryable(client: unknown): void {
  const query = (client as { query?: unknown } | null | undefined)?.query;
  if (typeof query !== "function") {
    throw new InvalidJobError("client must have a query method, such as a pg PoolClient");
  }
}

interface JobInput {
  name: string;
  payload: unknown;
  maxAttempts: number;
  runAt: unknown;
  uniqueKey: unknown;
}

/** Throws `InvalidJobError` for bad input, otherwise returns the payload as JSON. */
export function validateJob({ name, payload, maxAttempts, runAt, uniqueKey }: JobInput): string {
  assertQueueName(name);
  assertUniqueKey(uniqueKey);
  assertPositiveInteger("maxAttempts", maxAttempts);
  if (runAt !== undefined && !(runAt instanceof Date && !Number.isNaN(runAt.getTime()))) {
    throw new InvalidJobError("runAt must be a valid Date");
  }
  return serializePayload(payload);
}

// The built-in type says `string`, but undefined and functions give `undefined`.
const stringify: (
  value: unknown,
  replacer: (key: string, value: unknown) => unknown,
) => string | undefined = (value, replacer) => JSON.stringify(value, replacer);

function serializePayload(payload: unknown): string {
  let problem: string | undefined;
  // Finds values that JSON.stringify accepts but that would be rejected or changed.
  const inspect = (key: string, value: unknown): unknown => {
    if (
      UNSTORABLE_CHARACTER.test(key) ||
      (typeof value === "string" && UNSTORABLE_CHARACTER.test(value))
    ) {
      problem = "it contains a null character or an unpaired surrogate";
    } else if (typeof value === "number" && !Number.isFinite(value)) {
      problem = `it contains ${String(value)}, which JSON would turn into null`;
    }
    return value;
  };

  let json: string | undefined;
  try {
    json = stringify(payload, inspect);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new InvalidJobError(`Payload cannot be serialized to JSON: ${reason}`, { cause: error });
  }
  if (json === undefined) {
    throw new InvalidJobError(
      `Payload cannot be serialized to JSON: got ${typeof payload}. Pass null for an empty payload`,
    );
  }
  if (problem !== undefined) {
    throw new InvalidJobError(`Payload cannot be stored: ${problem}`);
  }
  return json;
}
