// All settings come from environment variables (Supabase function secrets). Nothing secret is in code.
// They are read on every call so tests can change them.

const get = (name: string, fallback = ""): string => Deno.env.get(name) ?? fallback;

const bool = (name: string, fallback: boolean): boolean => {
  const raw = Deno.env.get(name);
  if (raw === undefined || raw === "") return fallback;
  return ["1", "true", "yes", "on"].includes(raw.toLowerCase());
};

const int = (name: string, fallback: number): number => {
  const n = Number.parseInt(get(name), 10);
  return Number.isFinite(n) ? n : fallback;
};

export function cfg() {
  return {
    // Prefer a pooled connection string you set yourself; fall back to the one Supabase provides.
    databaseUrl: get("DATABASE_URL") || get("SUPABASE_DB_URL"),
    supabaseUrl: get("SUPABASE_URL"),
    serviceRoleKey: get("SUPABASE_SERVICE_ROLE_KEY"),

    payclaimBaseUrl: get(
      "PAYCLAIM_BASE_URL",
      "https://vqloyfpnamfglsojkfnu.supabase.co/functions/v1/api/v1",
    ).replace(/\/+$/, ""),
    payclaimApiKey: get("PAYCLAIM_API_KEY"),
    payclaimWebhookSecret: get("PAYCLAIM_WEBHOOK_SECRET"),
    payclaimReceivingNumber: get("PAYCLAIM_RECEIVING_NUMBER"),
    payclaimReferenceExpiryMinutes: int("PAYCLAIM_REFERENCE_EXPIRY_MINUTES", 30),
    payclaimTimeoutSeconds: 8,
    payclaimWebhookMaxAgeSeconds: 300, // documented: reject signatures older than 5 minutes

    kycEncryptionKey: get("KYC_ENCRYPTION_KEY"),
    bootstrapToken: get("BOOTSTRAP_TOKEN"),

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
