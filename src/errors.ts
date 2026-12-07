/** Thrown when a job is rejected before it reaches the database. */
export class InvalidJobError extends Error {
  override readonly name = "InvalidJobError";
}
