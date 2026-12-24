import { createHmac, timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { Pool } from "pg";

export const SESSION_COOKIE = "redz11_session";
const SESSION_MAX_AGE_SECONDS = 7 * 24 * 60 * 60;

const globalForPg = globalThis as unknown as { pgPool?: Pool };

function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = new Pool({ connectionString });
  }
  return globalForPg.pgPool;
}

export type SessionUser = {
  id: number;
  email: string;
  username: string | null;
  name: string | null;
  role: "USER" | "ADMIN";
};

function getSecret(): string {
  const secret = process.env["SESSION_SECRET"];
  if (!secret || secret.length < 32) {
    throw new Error("SESSION_SECRET must contain at least 32 characters");
  }
  return secret;
}

function signPayload(payload: string): string {
  return createHmac("sha256", getSecret()).update(payload).digest("base64url");
}

export function createSessionCookie(userId: number): { value: string; cookie: string } {
  const payload = Buffer.from(JSON.stringify({
    userId,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE_SECONDS,
  })).toString("base64url");
  const value = `${payload}.${signPayload(payload)}`;
  const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : "";
  return {
    value,
    cookie: `${SESSION_COOKIE}=${value}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${SESSION_MAX_AGE_SECONDS}${secure}`,
  };
}

export function createLogoutCookie(): string {
  const secure = process.env["NODE_ENV"] === "production" ? "; Secure" : "";
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0${secure}`;
}

function getCookieValue(request: Request): string | null {
  const cookieHeader = request.headers.get("cookie");
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name === SESSION_COOKIE) return rest.join("=");
  }
  return null;
}

export async function getSessionUser(request: Request): Promise<SessionUser | null> {
  const value = getCookieValue(request);
  if (!value) return null;
  const separator = value.lastIndexOf(".");
  if (separator < 1) return null;
  const payload = value.slice(0, separator);
  const signature = value.slice(separator + 1);
  let signatureBytes: Buffer;
  let expectedBytes: Buffer;
  try {
    signatureBytes = Buffer.from(signature, "base64url");
    expectedBytes = Buffer.from(signPayload(payload), "base64url");
  } catch {
    return null;
  }
  if (signatureBytes.length !== expectedBytes.length ||
      !timingSafeEqual(signatureBytes, expectedBytes)) {
    return null;
  }

  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as {
      userId?: unknown;
      exp?: unknown;
    };
    if (typeof parsed.userId !== "number" ||
        typeof parsed.exp !== "number" ||
        parsed.exp < Math.floor(Date.now() / 1000)) {
      return null;
    }
    const result = await getPool().query(
      'SELECT "id", "email", "username", "name", "role" FROM "User" WHERE "id" = $1',
      [parsed.userId]
    );
    const row = result.rows[0] as SessionUser | undefined;
    if (!row || (row.role !== "USER" && row.role !== "ADMIN")) return null;
    return row;
  } catch {
    return null;
  }
}

export async function requireAdmin(
  request: Request
): Promise<SessionUser | NextResponse> {
  const user = await getSessionUser(request);
  if (!user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  if (user.role !== "ADMIN") {
    return NextResponse.json({ error: "Administrator access required" }, { status: 403 });
  }
  return user;
}

export async function requireSelfOrAdmin(
  request: Request,
  userId: number
): Promise<SessionUser | NextResponse> {
  const user = await getSessionUser(request);
  if (!user) {
    return NextResponse.json({ error: "Authentication required" }, { status: 401 });
  }
  if (user.role !== "ADMIN" && user.id !== userId) {
    return NextResponse.json({ error: "Access denied" }, { status: 403 });
  }
  return user;
}
