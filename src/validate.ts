import { InvalidJobError } from "./errors.js";

const MAX_QUEUE_NAME_LENGTH = 255;
// The largest value the `integer` column max_attempts can hold.
const MAX_MAX_ATTEMPTS = 2_147_483_647;

interface JobInput {
  name: string;
  payload: unknown;
  maxAttempts: number;
  runAt: Date | undefined;
}

/** Throws `InvalidJobError` for bad input, otherwise returns the payload as JSON. */
export function validateJob({ name, payload, maxAttempts, runAt }: JobInput): string {
  if (name.trim() === "") {
    throw new InvalidJobError("Queue name must not be empty or only whitespace");
  }
  if (name.length > MAX_QUEUE_NAME_LENGTH) {
    throw new InvalidJobError(
      `Queue name must be at most ${String(MAX_QUEUE_NAME_LENGTH)} characters, got ${String(name.length)}`,
    );
  }
  if (!Number.isInteger(maxAttempts) || maxAttempts < 1 || maxAttempts > MAX_MAX_ATTEMPTS) {
    throw new InvalidJobError(
      `maxAttempts must be an integer from 1 to ${String(MAX_MAX_ATTEMPTS)}, got ${String(maxAttempts)}`,
    );
  }
  if (runAt !== undefined && Number.isNaN(runAt.getTime())) {
    throw new InvalidJobError("runAt must be a valid Date, got an Invalid Date");
  }
  return serializePayload(payload);
}

// The built-in type says `string`, but undefined and functions give `undefined`.
const stringify: (value: unknown) => string | undefined = (value) => JSON.stringify(value);

function serializePayload(payload: unknown): string {
  let json: string | undefined;
  try {
    json = stringify(payload);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new InvalidJobError(`Payload cannot be serialized to JSON: ${reason}`, { cause: error });
  }
  if (json === undefined) {
    throw new InvalidJobError(
      `Payload cannot be serialized to JSON: got ${typeof payload}. Pass null for an empty payload`,
    );
  }
  return json;
}
