import "server-only";

import { after } from "next/server";
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { mailTransport, sendAccountMail } from "./account-mail";
import { database } from "./search-repository";

const errors = {
  email: "Enter a valid email address.",
  password: "Use a password with 12 to 128 characters.",
  token: "This link is invalid or has expired. Request a new link.",
  verification: "The password does not match this signup. Enter the password you chose when signing up.",
  rate: "Too many attempts. Try again in 15 minutes.",
  unavailable: "Email account access is not configured.",
};

export class PasswordAccountError extends Error {
  constructor(readonly code: keyof typeof errors) {
    super(errors[code]);
  }
}

export function passwordConfigured() {
  const mode = process.env.HUNT_AUTH_MODE;
  return (mode === "accounts" || mode === "google") && process.env.HUNT_DEMO_MODE !== "true" &&
    Boolean(process.env.HUNT_DATABASE_URL?.trim()) && (process.env.AUTH_SECRET?.length ?? 0) >= 32;
}

export function mailConfigured() {
  return mailTransport() !== null;
}

function configuredMail() {
  const transport = mailTransport();
  if (!passwordConfigured() || !transport) throw new PasswordAccountError("unavailable");
  return transport;
}

function normalizeEmail(input: string) {
  if (typeof input !== "string" || input.length > 320) throw new PasswordAccountError("email");
  const email = input.trim().toLowerCase();
  const [local, domain, extra] = email.split("@");
  if (email.length > 254 || extra !== undefined || !domain?.includes(".") ||
      !/^[a-z0-9.!#$%&'*+/=?^_\x60{|}~-]{1,64}$/.test(local) ||
      local.startsWith(".") || local.endsWith(".") || local.includes("..") ||
      domain.split(".").some((part) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part))) {
    throw new PasswordAccountError("email");
  }
  return email;
}

function validatePassword(password: string) {
  const length = typeof password === "string" && password.length <= 256 ? [...password].length : 0;
  if (length < 12 || length > 128) throw new PasswordAccountError("password");
}

const digest = (value: string) => createHash("sha256").update(value).digest("hex");

function tokenHash(token: string) {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) throw new PasswordAccountError("token");
  return digest(token);
}

// scrypt-v1 uses 32 MiB per derivation and three passes. Keep the version with the salt.
function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    scrypt(password, salt, 64, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, key) => error ? reject(error) : resolve(key));
  });
}

async function passwordHash(password: string) {
  const salt = randomBytes(16).toString("hex");
  return "scrypt-v1$" + salt + "$" + (await derive(password, salt)).toString("hex");
}

async function passwordMatches(password: string, encoded?: string) {
  // Spend the same derivation cost on unknown and pending identities.
  const [version, salt, hash] = encoded?.split("$") ?? [];
  const actual = await derive(password, salt ?? randomBytes(16).toString("hex"));
  return version === "scrypt-v1" && /^[a-f0-9]{128}$/.test(hash) &&
    timingSafeEqual(actual, Buffer.from(hash, "hex"));
}

async function rateLimit(action: "register" | "reset" | "login" | "verify", email: string) {
  const result = await database().query(`
    WITH expired AS (
      DELETE FROM account_rate_limits WHERE bucket IN (
        SELECT bucket FROM account_rate_limits WHERE expires_at <= now() AND bucket <> $1 LIMIT 100
      )
    )
    INSERT INTO account_rate_limits AS limits (bucket, attempts, expires_at)
    VALUES ($1, 1, now() + interval '15 minutes')
    ON CONFLICT (bucket) DO UPDATE SET
      attempts = CASE WHEN limits.expires_at <= now() THEN 1 ELSE limits.attempts + 1 END,
      expires_at = CASE WHEN limits.expires_at <= now() THEN excluded.expires_at ELSE limits.expires_at END
    WHERE limits.expires_at <= now() OR limits.attempts < $2
    RETURNING attempts
  `, [digest(action + ":" + email), action === "login" || action === "verify" ? 8 : 3]);
  if (!result.rowCount) throw new PasswordAccountError("rate");
}

export async function registerAccount(input: string, password: string): Promise<void> {
  const transport = configuredMail();
  const email = normalizeEmail(input);
  validatePassword(password);
  await rateLimit("register", email);
  const token = randomBytes(32).toString("base64url");
  const result = await database().query(`
    WITH expired AS (
      DELETE FROM pending_signups WHERE token_hash IN (
        SELECT token_hash FROM pending_signups WHERE expires_at <= now() LIMIT 100
      )
    )
    INSERT INTO pending_signups (token_hash, email, password_hash, expires_at)
    SELECT $1, $2::varchar, $3, now() + interval '30 minutes'
    WHERE NOT EXISTS (SELECT 1 FROM password_accounts WHERE email = $2)
  `, [digest(token), email, await passwordHash(password)]);
  if (result.rowCount) after(() => sendAccountMail(transport, email, "verify-email", token));
}

export async function verifyAccount(token: string, password: string): Promise<void> {
  if (!passwordConfigured()) throw new PasswordAccountError("unavailable");
  const hash = tokenHash(token);
  validatePassword(password);
  const pending = await database().query<{ email: string; password_hash: string }>(
    "SELECT email, password_hash FROM pending_signups WHERE token_hash = $1 AND expires_at > now()", [hash],
  );
  const signup = pending.rows[0];
  if (!signup) throw new PasswordAccountError("token");
  await rateLimit("verify", signup.email);
  if (!await passwordMatches(password, signup.password_hash)) throw new PasswordAccountError("verification");
  // Each signup has its own password. Only the first successful verification can create an owner.
  const result = await database().query(`
    WITH claimed AS (
      DELETE FROM pending_signups WHERE token_hash = $1 AND expires_at > now()
      RETURNING email, password_hash
    )
    INSERT INTO password_accounts (account_id, email, password_hash)
    SELECT $2, email, password_hash FROM claimed ON CONFLICT (email) DO NOTHING
  `, [hash, randomBytes(32).toString("hex")]);
  if (!result.rowCount) throw new PasswordAccountError("token");
}

export async function requestPasswordReset(input: string): Promise<void> {
  const transport = configuredMail();
  const email = normalizeEmail(input);
  await rateLimit("reset", email);
  const token = randomBytes(32).toString("base64url");
  const result = await database().query(`
    UPDATE password_accounts SET reset_hash = $2, reset_expires_at = now() + interval '30 minutes'
    WHERE email = $1
  `, [email, digest(token)]);
  if (result.rowCount) after(() => sendAccountMail(transport, email, "reset-password", token));
}

export async function resetPassword(token: string, password: string): Promise<void> {
  if (!passwordConfigured()) throw new PasswordAccountError("unavailable");
  validatePassword(password);
  const hash = tokenHash(token);
  // Avoid performing an expensive password derivation for an invented token.
  const valid = await database().query(
    "SELECT 1 FROM password_accounts WHERE reset_hash = $1 AND reset_expires_at > now()", [hash],
  );
  if (!valid.rowCount) throw new PasswordAccountError("token");
  const result = await database().query(`
    UPDATE password_accounts SET password_hash = $2, credential_version = credential_version + 1,
      reset_hash = NULL, reset_expires_at = NULL
    WHERE reset_hash = $1 AND reset_expires_at > now()
  `, [hash, await passwordHash(password)]);
  if (!result.rowCount) throw new PasswordAccountError("token");
}

export async function authenticatePassword(input: unknown, password: unknown) {
  if (!passwordConfigured() || typeof input !== "string" || typeof password !== "string") return null;
  let email: string;
  try {
    email = normalizeEmail(input);
    validatePassword(password);
    await rateLimit("login", email);
  } catch (error) {
    if (error instanceof PasswordAccountError) return null;
    throw error;
  }
  const result = await database().query<{ account_id: string; password_hash: string; credential_version: number }>(
    "SELECT account_id, password_hash, credential_version FROM password_accounts WHERE email = $1", [email],
  );
  const account = result.rows[0];
  if (!await passwordMatches(password, account?.password_hash) || !account) return null;
  return { id: account.account_id, email, credentialVersion: account.credential_version };
}

export async function passwordSessionValid(id: string, version: number) {
  if (!passwordConfigured() || !Number.isSafeInteger(version) || version < 1) return false;
  const result = await database().query(
    "SELECT 1 FROM password_accounts WHERE account_id = $1 AND credential_version = $2", [id, version],
  );
  return result.rowCount === 1;
}
