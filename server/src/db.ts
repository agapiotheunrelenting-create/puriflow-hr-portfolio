import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { config } from "./config.js";
import { repoPath } from "./paths.js";

// Return int8/numeric as JS numbers (our values are small) and dates as ISO strings.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1700, (v) => Number(v));
pg.types.setTypeParser(1082, (v) => v);

let pool: pg.Pool;

function withDatabase(url: string, name: string) {
  const u = new URL(url);
  u.pathname = "/" + name;
  return u.toString();
}

function poolFor(url: string, max = 10) {
  return new pg.Pool({
    connectionString: url,
    max,
    // fail fast with a clear message (shown on the setup page) instead of hanging at startup
    connectionTimeoutMillis: 20_000,
    ssl: config.dbSsl ? { rejectUnauthorized: false } : undefined,
  });
}

/** Create the HR database on a shared server if needed, then connect to it. */
export async function connect() {
  let url = config.databaseUrl;
  const wanted = config.hrDatabaseName;
  if (wanted && !/^[a-z_][a-z0-9_]*$/.test(wanted)) throw new Error("HR_DB_NAME must be lower-case letters, digits and _");
  if (wanted && new URL(url).pathname.slice(1) !== wanted) {
    const admin = poolFor(url, 1);
    const { rowCount } = await admin.query("select 1 from pg_database where datname = $1", [wanted]);
    if (!rowCount) {
      await admin.query(`create database ${wanted}`);
      console.log(`Created database ${wanted}`);
    }
    await admin.end();
    url = withDatabase(url, wanted);
  }
  pool = poolFor(url);
  pool.on("error", (e) => console.error("Postgres pool error", e.message));
  await migrate();
}

export function db() {
  return pool;
}

export async function q<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  return pool.query<T>(text, params);
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = []) {
  const r = await pool.query<T>(text, params);
  return r.rows[0] as T | undefined;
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
  const dir = repoPath("server/migrations");
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort();
  const c = await pool.connect();
  // a migration's own report (raise notice), e.g. what a data correction changed
  const notice = (n: { message?: string }) => void (n.message && console.log(n.message));
  try {
    await c.query("select pg_advisory_lock(727001)");
    await c.query("create table if not exists schema_migrations (name text primary key, applied_at timestamptz not null default now())");
    const done = new Set((await c.query("select name from schema_migrations")).rows.map((r) => r.name));
    c.on("notice", notice);
    for (const f of files) {
      if (done.has(f)) continue;
      const sql = fs.readFileSync(path.join(dir, f), "utf8");
      await c.query("begin");
      try {
        await c.query(sql);
        await c.query("insert into schema_migrations(name) values ($1)", [f]);
        await c.query("commit");
        console.log(`Applied migration ${f}`);
      } catch (e) {
        await c.query("rollback");
        throw e;
      }
    }
  } finally {
    c.removeListener("notice", notice);
    await c.query("select pg_advisory_unlock(727001)").catch(() => {});
    c.release();
  }
}
