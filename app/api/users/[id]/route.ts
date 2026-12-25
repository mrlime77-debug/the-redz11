import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { requireSelfOrAdmin } from "@/lib/auth";
import { hashPassword } from "@/lib/password";
import { z } from "zod";
import { getClientIp, parseJsonStrict, validateOrigin } from "@/lib/security";

type RouteContext = { params: Promise<{ id: string }> };
const globalForPg = globalThis as unknown as { pgPool?: Pool };
function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = createSecurePool(connectionString);
  }
  return globalForPg.pgPool;
}

function parseId(rawId: string): number | null {
  if (!/^\d+$/.test(rawId)) return null;
  const id = Number(rawId);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

const PUBLIC_COLUMNS =
  '"id", "email", "username", "name", "role", "createdAt", "updatedAt"';

export async function GET(request: Request, context: RouteContext) {
  const id = parseId((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
  const authorized = await requireSelfOrAdmin(request, id);
  if (authorized instanceof NextResponse) return authorized;
  try {
    const result = await getPool().query(
      `SELECT ${PUBLIC_COLUMNS} FROM "User" WHERE "id" = $1`,
      [id]
    );
    if (!result.rows[0]) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    return NextResponse.json({ user: result.rows[0] });
  } catch (err) {
    console.error("Failed to fetch user:", err);
    return NextResponse.json({ error: "Failed to fetch user" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const id = parseId((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
  const authorized = await requireSelfOrAdmin(request, id);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const parsed = await parseJsonStrict(request, z.object({
      email: z.string().trim().email().optional(),
      username: z.string().trim().min(1).nullable().optional(),
      name: z.string().trim().min(1).nullable().optional(),
      role: z.enum(["USER", "ADMIN"]).optional(),
      password: z.string().min(8).optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;

    const existing = await getPool().query(
      `SELECT ${PUBLIC_COLUMNS} FROM "User" WHERE "id" = $1`,
      [id]
    );
    if (!existing.rows[0]) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }

    const raw = parsed.data;
    const updates: Array<{ column: string; value: string | null }> = [];

    if ("email" in raw) {
      if (typeof raw.email !== "string") {
        return NextResponse.json({ error: "email must be a string" }, { status: 400 });
      }
      const email = raw.email.trim().toLowerCase();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return NextResponse.json({ error: "valid email is required" }, { status: 400 });
      }
      const duplicate = await getPool().query(
        'SELECT "id" FROM "User" WHERE "email" = $1 AND "id" <> $2',
        [email, id]
      );
      if (duplicate.rowCount && duplicate.rowCount > 0) {
        return NextResponse.json({ error: "A user with this email already exists" }, { status: 409 });
      }
      updates.push({ column: "email", value: email });
    }
    if ("username" in raw) {
      if (raw.username !== null && (typeof raw.username !== "string" || !raw.username.trim())) {
        return NextResponse.json({ error: "username must be a non-empty string or null" }, { status: 400 });
      }
      updates.push({ column: "username", value: raw.username === null ? null : (raw.username as string).trim() });
    }
    if ("name" in raw) {
      if (raw.name !== null && (typeof raw.name !== "string" || !raw.name.trim())) {
        return NextResponse.json({ error: "name must be a non-empty string or null" }, { status: 400 });
      }
      updates.push({ column: "name", value: raw.name === null ? null : (raw.name as string).trim() });
    }
    if ("role" in raw) {
      const role = raw.role!;
      if (authorized.role !== "ADMIN") {
        return NextResponse.json({ error: "Only administrators can change roles" }, { status: 403 });
      }
      updates.push({ column: "role", value: role });
    }
    if ("password" in raw) {
      if (typeof raw.password !== "string" || raw.password.length < 8) {
        return NextResponse.json({ error: "password must be at least 8 characters" }, { status: 400 });
      }
      updates.push({ column: "passwordHash", value: hashPassword(raw.password!) });
    }

    if (updates.length === 0) {
      return NextResponse.json({ user: existing.rows[0] });
    }

    const setClauses = updates.map((update, index) => `"${update.column}" = $${index + 1}`);
    const values = updates.map((update) => update.value);
    values.push(String(id));
    const result = await getPool().query(
      `UPDATE "User" SET ${setClauses.join(", ")}, "updatedAt" = NOW() WHERE "id" = $${values.length} RETURNING ${PUBLIC_COLUMNS}`,
      values
    );
    if (!result.rows[0]) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    if (raw.password !== undefined || raw.role !== undefined) {
      await getPool().query(
        'UPDATE "User" SET "sessionVersion" = "sessionVersion" + 1 WHERE "id" = $1',
        [id]
      );
      console.info("role_changed", raw.role !== undefined ? { userId: id, ip: getClientIp(request) } : { userId: id, ip: getClientIp(request), passwordChanged: true });
    }
    return NextResponse.json({ user: result.rows[0] });
  } catch (err) {
    const code = typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
    if (code === "23505") {
      return NextResponse.json({ error: "A user with this email already exists" }, { status: 409 });
    }
    console.error("Failed to update user:", err);
    return NextResponse.json({ error: "Failed to update user" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const id = parseId((await context.params).id);
  if (!id) return NextResponse.json({ error: "Invalid user id" }, { status: 400 });
  const authorized = await requireSelfOrAdmin(request, id);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const result = await getPool().query(
      'DELETE FROM "User" WHERE "id" = $1 RETURNING "id"',
      [id]
    );
    if (result.rowCount === 0) {
      return NextResponse.json({ error: "User not found" }, { status: 404 });
    }
    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    console.error("Failed to delete user:", err);
    return NextResponse.json({ error: "Failed to delete user" }, { status: 500 });
  }
}
