// All settings come from environment variables. Nothing secret is in code. Read on every call so tests
// can change them. Ported from the Deno config; adds MySQL, Gmail SMTP and the app base URL.
const env = (name, fallback = "") => process.env[name] ?? fallback;

const bool = (name, fallback) => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
};

const int = (name, fallback) => {
  const n = Number.parseInt(env(name), 10);
  return Number.isFinite(n) ? n : fallback;
};

/** Accepts either a single DATABASE_URL (mysql://user:pass@host:port/name) or the separate DB_* vars. */
// On Hostinger shared hosting the Node.js app must reach MySQL over TCP at 127.0.0.1: "localhost" can
// resolve to IPv6 (::1), and the database user has no grant there. Normalise it so either form works.
const tcpHost = (host) => (host === "localhost" ? "127.0.0.1" : host);

function database() {
  const url = env("DATABASE_URL");
  if (url) {
    try {
      const u = new URL(url);
      return {
        dbHost: tcpHost(decodeURIComponent(u.hostname)),
        dbPort: Number(u.port || 3306),
        dbUser: decodeURIComponent(u.username),
        dbPassword: decodeURIComponent(u.password),
        dbName: decodeURIComponent(u.pathname.replace(/^\//, "")),
      };
    } catch { /* fall through to DB_* vars */ }
  }
  return {
    dbHost: tcpHost(env("DB_HOST", "127.0.0.1")),
    dbPort: int("DB_PORT", 3306),
    dbUser: env("DB_USER", "root"),
    dbPassword: env("DB_PASSWORD"),
    dbName: env("DB_NAME", "ef"),
  };
}

export function cfg() {
  return {
    ...database(),
    dbPoolSize: int("DB_POOL_SIZE", 5),

    // Where KYC photos are stored on disk (a private directory, never under public_html).
    uploadsDir: env("UPLOADS_DIR", "./private/kyc"),
    // Public base URL of this API, used to build the webhook address shown to the CEO.
    appBaseUrl: env("APP_BASE_URL").replace(/\/+$/, ""),
    // The one-time setup link password, used to create the first Developer/Owner. Removed after setup.
    setupToken: env("SETUP_TOKEN"),
    bootstrapToken: env("BOOTSTRAP_TOKEN"),

    // In-app Android updates: the CI build publishes the newest APK and latest.json here, and the app
    // reads them from a public path. apkDir must live OUTSIDE the deploy directory so a redeploy of the
    // backend does not wipe published APKs. releaseToken guards the publish endpoint (shared with CI).
    apkDir: env("APK_DIR", "./public-apk"),
    releaseToken: env("RELEASE_TOKEN"),

    payclaimBaseUrl: env("PAYCLAIM_BASE_URL", "https://api.payandclaim.example/v1").replace(/\/+$/, ""),
    payclaimApiKey: env("PAYCLAIM_API_KEY"),
    payclaimWebhookSecret: env("PAYCLAIM_WEBHOOK_SECRET"),
    payclaimReceivingNumber: env("PAYCLAIM_RECEIVING_NUMBER"),
    payclaimReferenceExpiryMinutes: int("PAYCLAIM_REFERENCE_EXPIRY_MINUTES", 30),
    payclaimTimeoutSeconds: 8,
    payclaimWebhookMaxAgeSeconds: 300,

    kycEncryptionKey: env("KYC_ENCRYPTION_KEY"),

    // Email. Gmail SMTP is the default sender (about 500 messages a day); Brevo stays available.
    gmailUser: env("GMAIL_USER"),
    gmailAppPassword: env("GMAIL_APP_PASSWORD"),
    emailSenderName: env("EMAIL_SENDER_NAME", "Eastward Farms"),

    requireKycApprovedForPos: bool("REQUIRE_KYC_APPROVED_FOR_POS", true),
    requireLocationForShift: bool("REQUIRE_LOCATION_FOR_SHIFT", true),
    locationPingIntervalSeconds: int("LOCATION_PING_INTERVAL_SECONDS", 120),
    locationStaleAfterSeconds: int("LOCATION_STALE_AFTER_SECONDS", 600),
    locationMaxBatch: 100,
    locationMaxAgeHours: 48,

    apiTokenDays: int("API_TOKEN_DAYS", 60),
    apiLoginMaxFailures: int("API_LOGIN_MAX_FAILURES", 5),
    apiLoginLockoutMinutes: int("API_LOGIN_LOCKOUT_MINUTES", 15),
  };
}
