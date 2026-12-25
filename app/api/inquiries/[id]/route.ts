import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { db } from "@/prisma/db";
import { requireAdmin } from "@/lib/auth";
import { validateOrigin } from "@/lib/security";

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

export async function GET(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid inquiry id" }, { status: 400 });
    const inquiry = (await db.orm.public.Inquiry.all()).find((item) => item.id === id);
    if (!inquiry) return NextResponse.json({ error: "Inquiry not found" }, { status: 404 });
    return NextResponse.json({ inquiry });
  } catch (err) {
    console.error("Failed to fetch inquiry:", err);
    return NextResponse.json({ error: "Failed to fetch inquiry" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid inquiry id" }, { status: 400 });
    const res = await getPool().query('DELETE FROM "Inquiry" WHERE "id" = $1 RETURNING "id"', [id]);
    if (res.rowCount === 0) return NextResponse.json({ error: "Inquiry not found" }, { status: 404 });
    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    console.error("Failed to delete inquiry:", err);
    return NextResponse.json({ error: "Failed to delete inquiry" }, { status: 500 });
  }
}