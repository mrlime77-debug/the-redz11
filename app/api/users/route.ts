import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { z } from "zod";
import { getClientIp, parseJsonStrict, rateLimit, validateOrigin } from "@/lib/security";

const globalForPg = globalThis as unknown as { pgPool?: Pool };
function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = createSecurePool(connectionString);
  }
  return globalForPg.pgPool;
}

export async function GET(request: Request) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  try {
    const result = await getPool().query(
      'SELECT "id", "email", "username", "name", "role", "createdAt", "updatedAt" FROM "User" ORDER BY "id" ASC'
    );
    return NextResponse.json({ users: result.rows });
  } catch (err) {
    console.error("Failed to fetch users:", err);
    return NextResponse.json({ error: "Failed to fetch users" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  const ipLimit = rateLimit(`registration:ip:${getClientIp(request)}`, 5, 15 * 60 * 1000);
  if (ipLimit) return ipLimit;
  try {
    const parsed = await parseJsonStrict(request, z.object({
      email: z.string().trim().email("valid email is required"),
      password: z.string().min(8, "password must be at least 8 characters"),
      username: z.string().trim().min(1).optional(),
      name: z.string().trim().min(1).optional(),
      role: z.enum(["USER", "ADMIN"]).optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const raw = parsed.data;
    const email = raw.email.toLowerCase();
    const username = raw.username ?? null;
    const name = raw.name ?? null;
    const role = raw.role ?? "USER";

    const duplicate = await getPool().query('SELECT "id" FROM "User" WHERE "email" = $1', [email]);
    if (duplicate.rowCount && duplicate.rowCount > 0) {
      return NextResponse.json({ error: "A user with this email already exists" }, { status: 409 });
    }

    const passwordHash = hashPassword(raw.password);
    const result = await getPool().query(
      'INSERT INTO "User" ("email", "username", "name", "passwordHash", "role", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, NOW(), NOW()) RETURNING "id", "email", "username", "name", "role", "createdAt", "updatedAt"',
      [email, username, name, passwordHash, role]
    );
    return NextResponse.json({ user: result.rows[0] }, { status: 201 });
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
    if (code === "23505") {
      return NextResponse.json({ error: "A user with this email already exists" }, { status: 409 });
    }
    console.error("Failed to create user:", err);
    return NextResponse.json({ error: "Failed to create user" }, { status: 500 });
  }
}
