import { NextResponse } from "next/server";
import { Pool } from "pg";
import { requireAdmin } from "@/lib/auth";
import { hashPassword } from "@/lib/password";

const globalForPg = globalThis as unknown as { pgPool?: Pool };
function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = new Pool({ connectionString });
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
  try {
    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }

    const raw = body as Record<string, unknown>;
    const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "valid email is required" }, { status: 400 });
    }
    if (typeof raw.password !== "string" || raw.password.length < 8) {
      return NextResponse.json({ error: "password must be at least 8 characters" }, { status: 400 });
    }

    let username: string | null = null;
    if ("username" in raw) {
      if (typeof raw.username !== "string" || !raw.username.trim()) {
        return NextResponse.json({ error: "username must be a non-empty string" }, { status: 400 });
      }
      username = raw.username.trim();
    }
    let name: string | null = null;
    if ("name" in raw) {
      if (typeof raw.name !== "string" || !raw.name.trim()) {
        return NextResponse.json({ error: "name must be a non-empty string" }, { status: 400 });
      }
      name = raw.name.trim();
    }

    const role = typeof raw.role === "string" ? raw.role.trim().toUpperCase() : "USER";
    if (role !== "USER" && role !== "ADMIN") {
      return NextResponse.json({ error: "role must be one of USER, ADMIN" }, { status: 400 });
    }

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
