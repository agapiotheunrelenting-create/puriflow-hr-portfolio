import crypto from "node:crypto";
import { cleanBaseUrl } from "../../shared/links.js";

const env = process.env;

export const config = {
  port: Number(env.PORT ?? 3000),
  isProd: env.NODE_ENV === "production",
  databaseUrl: env.DATABASE_URL ?? "postgres://postgres@localhost:5432/puriflow_hr",
  // When the HR app shares a Postgres server with another app, it keeps its data in
  // its own database (created on first start) instead of the server's default one.
  hrDatabaseName: env.HR_DB_NAME ?? "",
  dataKey: env.DATA_KEY ?? "",
  adminEmail: (env.ADMIN_EMAIL ?? "").trim().toLowerCase(),
  adminPassword: env.ADMIN_PASSWORD ?? "",
  adminName: env.ADMIN_NAME ?? "Senior Manager",
  // Secrets are trimmed: a key pasted into Render with a trailing space or newline would otherwise fail.
  anthropicKey: (env.ANTHROPIC_API_KEY ?? "").trim(),
  anthropicModel: (env.ANTHROPIC_MODEL ?? "").trim() || "claude-opus-5-5",
  elevenLabsKey: (env.ELEVENLABS_API_KEY ?? "").trim(),
  elaraVoiceId: (env.ELARA_VOICE_ID ?? "").trim() || "7RRrenjrDSsWoSiKieqd",
  elaraVoiceModel: (env.ELARA_VOICE_MODEL ?? "").trim() || "eleven_v4",
  elaraVoiceMonthlyChars: Number(env.ELARA_VOICE_MONTHLY_CHARS ?? 40000) || 0,
  elaraDailyLimit: Number(env.ELARA_DAILY_LIMIT ?? 150) || 0,
  // Asking Elara aloud: speech to text by Groq's Whisper (Puriflow Ops' GROQ_API_KEY works here too).
  groqKey: (env.GROQ_API_KEY ?? "").trim(),
  elaraListenModel: (env.ELARA_LISTEN_MODEL ?? "").trim() || "whisper-large-v3-turbo",
  // cleaned: a stray space or invisible character pasted into the setting would break every link sent to candidates
  publicUrl: cleanBaseUrl(env.PUBLIC_URL) || cleanBaseUrl(env.RENDER_EXTERNAL_URL),
  // Puriflow Academy: its address, and the secret both apps share to sign the link (typed into Render, never logged)
  academyUrl: cleanBaseUrl(env.ACADEMY_URL),
  academyLinkSecret: (env.ACADEMY_LINK_SECRET ?? "").trim(),
  // Puriflow Forms' inbox: the browser sends documents to sign and reads the signed copies there, encrypted on the device
  formsInboxUrl: cleanBaseUrl(env.FORMS_INBOX_URL) || "https://puriflow-forms-inbox.onrender.com",
  // The Puriflow Ops sign-in rule: a session lasts a working day at most, and ends sooner when nobody uses it.
  sessionHours: 12,
  idleMinutes: Math.max(5, Number(env.SESSION_IDLE_MINUTES ?? 30) || 30),
  dbSsl: env.DATABASE_SSL === "true" || /render\.com/.test(env.DATABASE_URL ?? ""),
};

if (!config.dataKey) {
  if (config.isProd) {
    console.error("DATA_KEY is not set. Refusing to start: sensitive data cannot be protected without it.");
    process.exit(1);
  }
  config.dataKey = "dev-only-key-" + crypto.createHash("sha256").update("puriflow-dev").digest("hex");
}
