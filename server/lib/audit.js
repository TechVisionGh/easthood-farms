// One append-only audit row per sensitive action. The table refuses updates and deletes at the DB level.
export const NO_CTX = { ip: null };

export function clientIp(req) {
  const forwarded = req.headers["x-forwarded-for"];
  const first = String(forwarded ?? "").split(",")[0]?.trim();
  return first ? first.slice(0, 64) : null;
}

export async function audit(q, actorId, action, opts = {}) {
  await q`
    insert into farm.audit_events (actor_id, action, target_type, target_id, detail, ip_address)
    values (${actorId}, ${action}, ${opts.targetType ?? ""}, ${String(opts.targetId ?? "")},
            ${q.json(opts.detail ?? {})}, ${opts.ctx?.ip ?? null})`;
}
