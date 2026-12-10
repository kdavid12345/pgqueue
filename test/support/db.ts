import { randomUUID } from "node:crypto";
import pg from "pg";
import { inject } from "vitest";

const { Client, Pool } = pg;

export interface TestDatabase {
  pool: pg.Pool;
  /** Connection string, for connecting from another process. */
  url: string;
  drop(): Promise<void>;
}

export async function createTestDatabase(poolConfig: pg.PoolConfig = {}): Promise<TestDatabase> {
  const baseUrl = inject("databaseUrl");

  const name = `test_${randomUUID().replaceAll("-", "")}`;

  const admin = new Client({ connectionString: baseUrl });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();

  const url = new URL(baseUrl);
  url.pathname = `/${name}`;
  const pool = new Pool({ ...poolConfig, connectionString: url.toString() });

  // `pool.end()` resolves before its connections have finished closing. Dropping the
  // database then terminates them, and `pg` reports that as an uncaught error.
  const closed: Promise<void>[] = [];
  pool.on("connect", (client) => {
    closed.push(
      new Promise((resolve) => {
        client.once("end", resolve);
      }),
    );
  });

  return {
    pool,
    url: url.toString(),
    async drop() {
      await pool.end();
      await Promise.all(closed);
      const cleanup = new Client({ connectionString: baseUrl });
      await cleanup.connect();
      await cleanup.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await cleanup.end();
    },
  };
}
