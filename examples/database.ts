import pg from "pg";

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

/** Creates a pool from the DATABASE_URL environment variable, or exits with an explanation. */
export function createPool(): pg.Pool {
  const value = process.env["DATABASE_URL"];
  if (!value) {
    fail("DATABASE_URL is not set. Copy .env.example to .env, or set it in your shell.");
  }

  let protocol: string;
  try {
    protocol = new URL(value).protocol;
  } catch {
    // The value is not printed, because it contains a password.
    fail("DATABASE_URL is not a valid URL. Expected postgres://user:password@host:port/database");
  }
  if (protocol !== "postgres:" && protocol !== "postgresql:") {
    fail(`DATABASE_URL must start with postgres:// or postgresql://, not ${protocol}//`);
  }

  const pool = new pg.Pool({ connectionString: value });
  // Without a listener, a dropped idle connection (for example when PostgreSQL
  // restarts) would crash the process.
  pool.on("error", (error) => {
    console.error(`Idle database connection failed: ${error.message}`);
  });
  return pool;
}
