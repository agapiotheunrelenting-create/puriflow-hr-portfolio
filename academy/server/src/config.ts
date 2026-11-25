// Puriflow Academy settings, from the environment. Secrets are typed into Render by the owner and never logged.
const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3200),
  isProd: env.NODE_ENV === "production",
  databaseUrl: env.DATABASE_URL ?? "postgres://postgres@localhost:5432/puriflow_academy",
  // The Academy keeps its data in its own database on the shared Postgres server (created on first start),
  // separate from HR's and the Driver App's.
  dbName: env.ACADEMY_DB_NAME ?? "",
  dbSsl: env.DATABASE_SSL === "true" || /render\.com/.test(env.DATABASE_URL ?? ""),
  // Shared with Puriflow HR to sign the server-to-server link (at least 32 characters).
  linkSecret: (env.ACADEMY_LINK_SECRET ?? "").trim(),
  // Where HR lives, for "ask your manager" links (not secret).
  hrUrl: (env.HR_URL ?? "").trim().replace(/\/$/, ""),
  publicUrl: (env.PUBLIC_URL ?? env.RENDER_EXTERNAL_URL ?? "").replace(/\/$/, ""),
  // The Puriflow Ops sign-in rule: a session lasts a working day at most, and ends sooner when nobody uses it.
  sessionHours: 12,
  idleMinutes: Math.max(5, Number(env.SESSION_IDLE_MINUTES ?? 30) || 30),
  lockAfter: 5,
  lockMinutes: 15,
  // Game answers a learner may send a minute (taps, three times as many): well above a person's pace.
  answersPerMinute: Math.max(10, Number(env.ACADEMY_ANSWERS_PER_MINUTE ?? 60) || 60),
};
