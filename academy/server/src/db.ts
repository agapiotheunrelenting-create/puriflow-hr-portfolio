import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { config } from "./config.js";
import { repoPath } from "../../../server/src/paths.js";

pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
pg.types.setTypeParser(1082, (v) => v);

let pool: pg.Pool;

const poolFor = (url: string, max = 10) =>
  new pg.Pool({ connectionString: url, max, connectionTimeoutMillis: 20_000, ssl: config.dbSsl ? { rejectUnauthorized: false } : undefined });

/** Create the Academy's own database on a shared server if needed, then connect and migrate. */
export async function connect(url = config.databaseUrl, wanted = config.dbName) {
  if (wanted && !/^[a-z_][a-z0-9_]*$/.test(wanted)) throw new Error("ACADEMY_DB_NAME must be lower-case letters, digits and _");
  if (wanted && new URL(url).pathname.slice(1) !== wanted) {
    const admin = poolFor(url, 1);
    const { rowCount } = await admin.query("select 1 from pg_database where datname = $1", [wanted]);
    if (!rowCount) {
      await admin.query(`create database ${wanted}`);
      console.log(`Created database ${wanted}`);
    }
    await admin.end();
    const u = new URL(url);
    u.pathname = "/" + wanted;
    url = u.toString();
  }
  pool = poolFor(url);
  pool.on("error", (e) => console.error("Postgres pool error", e.message));
  await migrate();
}

export const db = () => pool;

export async function q<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  return pool.query<T>(text, params);
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  return (await pool.query<T>(text, params)).rows[0] as T | undefined;
}

export async function tx<T>(fn: (c: pg.PoolClient) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  try {
    await c.query("begin");
    const out = await fn(c);
    await c.query("commit");
    return out;
  } catch (e) {
    await c.query("rollback").catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

async function migrate() {
  const dir = repoPath("academy/server/migrations");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const c = await pool.connect();
  try {
    await c.query("select pg_advisory_lock(727101)");
    await c.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const done = new Set((await c.query("select name from schema_migrations")).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      await c.query("begin");
      try {
        await c.query(fs.readFileSync(path.join(dir, f), "utf8"));
        await c.query("insert into schema_migrations(name) values ($1)", [f]);
        await c.query("commit");
        console.log(`Applied migration ${f}`);
      } catch (e) {
        await c.query("rollback");
        throw e;
      }
    }
  } finally {
    await c.query("select pg_advisory_unlock(727101)").catch(() => {});
    c.release();
  }
}
