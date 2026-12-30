// Password reset requests. A manager or cashier asks; only the CEO approves; the one-time code is
// emailed to the CEO (or, for CEO/developer self-recovery, to the saved recovery email), never to the
// requester. Codes are stored only as a hash, last 30 minutes and allow 5 wrong tries. Ported to MySQL.
import { audit } from "./audit.js";
import { hashPassword, sha256Hex, timingSafeEqual } from "./crypto.js";
import { sendEmail } from "./email.js";
import { NotFound, ProviderError, RuleError } from "./errors.js";
import { getEmailSettings } from "./settings.js";

const CODE_MINUTES = 30;
const MAX_TRIES = 5;
const MAX_REQUESTS_PER_HOUR = 3;
const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export function newCode() {
  const raw = crypto.getRandomValues(new Uint8Array(8));
  const chars = [...raw].map((b) => ALPHABET[b % 32]).join("");
  return `${chars.slice(0, 4)}-${chars.slice(4)}`;
}

export const normaliseCode = (text) => text.toUpperCase().replace(/[^A-Z0-9]/g, "");
const hashCode = (id, code) => sha256Hex(`${id}:${normaliseCode(code)}`);
const label = (e) => `${e.full_name || e.username} (${e.username}, ${String(e.role).toLowerCase()})`;
const selfRecovers = (role) => role === "CEO" || role === "DEVELOPER";

async function expireOld(q) {
  await q`update farm.password_resets set status = 'EXPIRED'
          where (status = 'APPROVED' and expires_at < now())
             or (status = 'REQUESTED' and created_at < now() - interval 7 day)`;
}

export async function requestReset(q, username, role, ctx) {
  await expireOld(q);
  const [user] = await q`select * from farm.employees where lower(username) = ${username.trim().toLowerCase()}`;
  if (!user || !user.is_active || user.role !== role) return;
  const [recent] = await q`select count(*) as n from farm.password_resets where employee_id = ${user.id} and created_at > now() - interval 1 hour`;
  if (Number(recent.n) >= MAX_REQUESTS_PER_HOUR) return;
  const [open] = await q`select 1 as x from farm.password_resets where employee_id = ${user.id} and status in ('REQUESTED', 'APPROVED')`;
  if (open) return;

  if (!selfRecovers(user.role)) {
    const [row] = await q`insert into farm.password_resets (employee_id) values (${user.id}) returning id`;
    await audit(q, null, "password_reset.requested", { targetType: "PasswordReset", targetId: row.id, detail: { username: user.username }, ctx });
    return;
  }

  // CEO / developer self-recovery: email the code to the saved recovery address right away.
  const { ceoEmail } = await getEmailSettings(q);
  if (!ceoEmail) {
    await audit(q, null, "password_reset.ceo_no_email", { targetType: "FarmEmployee", targetId: user.id, ctx });
    return;
  }
  const code = newCode();
  const [row] = await q`insert into farm.password_resets (employee_id, status, expires_at, decided_at)
    values (${user.id}, 'APPROVED', date_add(now(), interval ${CODE_MINUTES} minute), now()) returning id`;
  await q`update farm.password_resets set code_hash = ${await hashCode(row.id, code)} where id = ${row.id}`;
  try {
    await sendEmail(q, ceoEmail, "Easthood Farms account recovery code",
      `Someone asked to reset the password for ${user.username}.\n\nYour code is: ${code}\n\n` +
      `It works for ${CODE_MINUTES} minutes. In the app, choose "I have a reset code", enter your username, this code and a new password.\n\n` +
      `If this was not you, ignore this message. Your password has not changed.`);
  } catch (e) {
    await q`update farm.password_resets set status = 'EXPIRED' where id = ${row.id}`;
    await audit(q, null, "password_reset.ceo_email_failed", { targetType: "FarmEmployee", targetId: user.id, ctx });
    if (!(e instanceof ProviderError)) throw e;
    return;
  }
  await audit(q, null, "password_reset.ceo_code_sent", { targetType: "PasswordReset", targetId: row.id, ctx });
}

export async function pendingResets(q) {
  await expireOld(q);
  return await q`select r.id, r.created_at, e.username, e.full_name, e.role
    from farm.password_resets r join farm.employees e on e.id = r.employee_id
    where r.status = 'REQUESTED' order by r.created_at`;
}

export async function approveReset(q, ceo, id, ctx) {
  await expireOld(q);
  const [row] = await q`select r.id, r.status, e.username, e.full_name, e.role
    from farm.password_resets r join farm.employees e on e.id = r.employee_id where r.id = ${id}`;
  if (!row) throw new NotFound();
  if (row.status !== "REQUESTED") throw new RuleError("That request has already been handled.");
  const { ceoEmail } = await getEmailSettings(q);
  if (!ceoEmail) throw new RuleError("Add your email address under Email setup first.");
  const code = newCode();
  await sendEmail(q, ceoEmail, `Easthood Farms reset code for ${row.username}`,
    `You approved a password reset for ${label(row)}.\n\nCode: ${code}\n\n` +
    `Give this code to ${row.full_name || row.username}. It works for ${CODE_MINUTES} minutes. ` +
    `In the app they choose "I have a reset code", then enter their username, this code and a new password.`);
  const res = await q.exec`update farm.password_resets set status = 'APPROVED', code_hash = ${await hashCode(id, code)},
      decided_by = ${ceo.id}, decided_at = now(), expires_at = date_add(now(), interval ${CODE_MINUTES} minute), attempts = 0
    where id = ${id} and status = 'REQUESTED'`;
  if (!res.affectedRows) throw new RuleError("That request has already been handled.");
  await audit(q, ceo.id, "password_reset.approved", { targetType: "PasswordReset", targetId: id, detail: { username: row.username }, ctx });
}

export async function denyReset(q, ceo, id, ctx) {
  const res = await q.exec`update farm.password_resets set status = 'DENIED', decided_by = ${ceo.id}, decided_at = now()
    where id = ${id} and status = 'REQUESTED'`;
  if (!res.affectedRows) throw new RuleError("That request has already been handled or does not exist.");
  await audit(q, ceo.id, "password_reset.denied", { targetType: "PasswordReset", targetId: id, ctx });
}

const BAD_CODE = "That code is not valid or has expired. Ask for a new one.";

export async function completeReset(q, username, code, newPassword, ctx) {
  await expireOld(q);
  const [user] = await q`select id, username from farm.employees where lower(username) = ${username.trim().toLowerCase()} and is_active`;
  if (!user) throw new RuleError(BAD_CODE, 400);
  const [row] = await q`select * from farm.password_resets where employee_id = ${user.id} and status = 'APPROVED' and expires_at > now()`;
  if (!row) throw new RuleError(BAD_CODE, 400);
  if (row.attempts >= MAX_TRIES) {
    await q`update farm.password_resets set status = 'EXPIRED' where id = ${row.id}`;
    throw new RuleError(BAD_CODE, 400);
  }
  if (!timingSafeEqual(await hashCode(row.id, code), row.code_hash)) {
    await q.exec`update farm.password_resets set attempts = attempts + 1,
        status = case when attempts + 1 >= ${MAX_TRIES} then 'EXPIRED' else status end where id = ${row.id}`;
    const [after] = await q`select attempts from farm.password_resets where id = ${row.id}`;
    await audit(q, null, "password_reset.bad_code", { targetType: "PasswordReset", targetId: row.id, detail: { tries: after.attempts }, ctx });
    throw new RuleError(BAD_CODE, 400);
  }
  const hash = await hashPassword(newPassword);
  await q.begin(async (t) => {
    const used = await t.exec`update farm.password_resets set status = 'USED' where id = ${row.id} and status = 'APPROVED'`;
    if (!used.affectedRows) throw new RuleError(BAD_CODE, 400);
    await t`update farm.employees set password_hash = ${hash} where id = ${user.id}`;
    await t`update farm.api_tokens set revoked_at = now() where employee_id = ${user.id} and revoked_at is null`;
    await audit(t, user.id, "password_reset.completed", { targetType: "PasswordReset", targetId: row.id, ctx });
  });
}

export async function resetRequestUsername(q, id) {
  const [row] = await q`select e.username from farm.password_resets r
    join farm.employees e on e.id = r.employee_id where r.id = ${id} and r.status in ('REQUESTED', 'APPROVED')`;
  if (!row) throw new NotFound();
  return row.username;
}

export async function setPasswordForRequest(q, ceo, id, password, ctx) {
  const hash = await hashPassword(password);
  await q.begin(async (t) => {
    const [row] = await t`select id, employee_id from farm.password_resets where id = ${id} and status in ('REQUESTED', 'APPROVED') for update`;
    if (!row) throw new NotFound();
    await t`update farm.password_resets set status = 'USED', decided_by = ${ceo.id}, decided_at = now() where id = ${id}`;
    await t`update farm.employees set password_hash = ${hash} where id = ${row.employee_id}`;
    await t`update farm.api_tokens set revoked_at = now() where employee_id = ${row.employee_id} and revoked_at is null`;
    await audit(t, ceo.id, "password_reset.set_by_ceo", { targetType: "PasswordReset", targetId: id, ctx });
  });
}
