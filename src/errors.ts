/** Thrown when input to the queue is rejected before it reaches the database. */
export class InvalidJobError extends Error {
  override readonly name = "InvalidJobError";
}
