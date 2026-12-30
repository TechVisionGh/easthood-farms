// Easthood Farms app API:  https://<project-ref>.supabase.co/functions/v1/api/v1/...
// Authenticated with the app's own bearer tokens, not a Supabase JWT (see supabase/config.toml).
import { handler } from "./handler.ts";

Deno.serve(handler);
