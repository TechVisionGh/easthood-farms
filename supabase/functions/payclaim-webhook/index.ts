// Public endpoint for Pay and Claim webhooks:
//   https://<project-ref>.supabase.co/functions/v1/payclaim-webhook
// Authenticated by the HMAC signature, not by a Supabase JWT (see supabase/config.toml).
import { webhookHandler } from "../_shared/webhook.ts";

Deno.serve(webhookHandler);
