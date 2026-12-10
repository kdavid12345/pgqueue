/** Thrown when input to the queue is rejected before it reaches the database. */
export class InvalidJobError extends Error {
  override readonly name = "InvalidJobError";
}

/**
 * The error a job fails with when its handler does not finish within the worker's
 * `timeoutMs`. It follows the normal retry rules.
 */
export class TimeoutError extends Error {
  override readonly name = "TimeoutError";
}

/**
 * The reason a handler's `signal` is aborted when its worker no longer holds the job:
 * the lease ran out and the job was recovered. Nothing is recorded for that run.
 */
export class LeaseLostError extends Error {
  override readonly name = "LeaseLostError";
}

/**
 * The reason a handler's `signal` is aborted when `stop()` has waited as long as it
 * will. The job is released for another worker, without using up an attempt.
 */
export class ShutdownError extends Error {
  override readonly name = "ShutdownError";
}

/**
 * Throw this from a handler to say that trying again will not help: the job is marked
 * dead at once, whatever its `maxAttempts` is.
 *
 * Use it when the job itself is the problem, such as a payload that is invalid or a
 * record that does not exist. Do not use it when the cause may pass, such as a network
 * timeout or a service that is down. Those are worth retrying.
 *
 * Pass a message, or an `Error` to wrap. A wrapped error becomes the `cause`, and its
 * message is the one stored on the job.
 */
export class NonRetryableError extends Error {
  override readonly name = "NonRetryableError";

  constructor(messageOrError: string | Error, options?: ErrorOptions) {
    if (typeof messageOrError === "string") {
      super(messageOrError, options);
    } else if (messageOrError instanceof Error) {
      super(messageOrError.message, { cause: messageOrError });
    } else {
      throw new TypeError("NonRetryableError needs a message or an Error");
    }
  }
}
