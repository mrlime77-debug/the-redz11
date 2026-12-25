import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { z } from "zod";
import { createSessionCookie } from "@/lib/auth";
import { verifyPassword } from "@/lib/password";
import {
  checkLoginLockout,
  clearLoginFailures,
  getClientIp,
  parseJsonStrict,
  recordLoginFailure,
  validateOrigin,
  rateLimit,
} from "@/lib/security";

const globalForPg = globalThis as unknown as { pgPool?: Pool };

function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = createSecurePool(connectionString);
  }
  return globalForPg.pgPool;
}

export async function POST(request: Request) {
  const originError = validateOrigin(request);
  if (originError) return originError;
  const ip = getClientIp(request);
  const ipLimit = rateLimit(`login:ip:${ip}`, 10, 15 * 60 * 1000);
  if (ipLimit) return ipLimit;

  const parsed = await parseJsonStrict(
    request,
    z.object({
      email: z.string().trim().email("valid email is required"),
      password: z.string().min(1, "password is required"),
    }).strict()
  );
  if ("response" in parsed) return parsed.response;
  const { email, password } = parsed.data;
  const lockKey = `${ip}:${email}`;
  const lockError = checkLoginLockout(lockKey);
  if (lockError) return lockError;

  try {
    const result = await getPool().query(
      'SELECT "id", "email", "username", "name", "passwordHash", "role", "sessionVersion" FROM "User" WHERE "email" = $1',
      [email]
    );
    const user = result.rows[0] as
      | { id: number; email: string; username: string | null; name: string | null; passwordHash: string | null; role: "USER" | "ADMIN"; sessionVersion: number }
      | undefined;
    if (!user || !verifyPassword(password, user.passwordHash)) {
      recordLoginFailure(lockKey);
      console.info("login_failed", { ip, email });
      return NextResponse.json({ error: "Invalid credentials" }, { status: 401 });
    }

    clearLoginFailures(lockKey);
    await getPool().query('UPDATE "User" SET "lastSeen" = NOW() WHERE "id" = $1', [user.id]);
    const session = createSessionCookie(user.id, user.sessionVersion);
    return NextResponse.json({
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        name: user.name,
        role: user.role,
      },
    }, {
      status: 200,
      headers: { "Set-Cookie": session.cookie },
    });
  } catch (err) {
    console.error("Login failed:", err);
    return NextResponse.json({ error: "Unable to log in" }, { status: 500 });
  }
}
