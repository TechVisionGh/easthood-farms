import type { Sql } from "./db.ts";

export interface Ctx {
  ip: string | null;
}

export const NO_CTX: Ctx = { ip: null };

export function clientIp(req: Request): string | null {
  const forwarded = req.headers.get("x-forwarded-for");
  const first = forwarded?.split(",")[0]?.trim();
  return first ? first.slice(0, 64) : null;
}

/** Write one append-only audit row. The table refuses updates and deletes at the database level. */
export async function audit(
  q: Sql,
  actorId: number | null,
  action: string,
  opts: { targetType?: string; targetId?: string | number; detail?: Record<string, unknown>; ctx?: Ctx } = {},
): Promise<void> {
  await q`
    insert into farm.audit_events (actor_id, action, target_type, target_id, detail, ip_address)
    values (${actorId}, ${action}, ${opts.targetType ?? ""}, ${String(opts.targetId ?? "")},
            ${q.json((opts.detail ?? {}) as never)}, ${opts.ctx?.ip ?? null})`;
}
