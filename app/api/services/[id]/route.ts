import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { db } from "@/prisma/db";
import { requireAdmin } from "@/lib/auth";
import { z } from "zod";
import { parseJsonStrict, validateOrigin } from "@/lib/security";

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

function toSlug(input: string): string {
  return input.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function GET(_req: Request, context: RouteContext) {
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid service id" }, { status: 400 });
    const service = (await db.orm.public.Service.all()).find((s) => s.id === id);
    if (!service) return NextResponse.json({ error: "Service not found" }, { status: 404 });
    return NextResponse.json({ service });
  } catch (err) {
    console.error("Failed to fetch service:", err);
    return NextResponse.json({ error: "Failed to fetch service" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid service id" }, { status: 400 });
    const parsed = await parseJsonStrict(request, z.object({
      title: z.string().trim().min(1).optional(),
      summary: z.string().trim().min(1).optional(),
      slug: z.string().trim().optional(),
      priceCents: z.number().int().nonnegative().nullable().optional(),
      featured: z.boolean().optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const existingAll = await db.orm.public.Service.all();
    const current = existingAll.find((s) => s.id === id);
    if (!current) return NextResponse.json({ error: "Service not found" }, { status: 404 });
    const raw = parsed.data;
    const updates: Record<string, string | number | boolean | null> = {};
    if ("title" in raw) {
      if (typeof raw.title !== "string" || !raw.title.trim()) return NextResponse.json({ error: "title must be a non-empty string" }, { status: 400 });
      updates.title = raw.title.trim();
    }
    if ("summary" in raw) {
      if (typeof raw.summary !== "string" || !raw.summary.trim()) return NextResponse.json({ error: "summary must be a non-empty string" }, { status: 400 });
      updates.summary = raw.summary.trim();
    }
    if ("slug" in raw) {
      if (typeof raw.slug !== "string") return NextResponse.json({ error: "slug must be a string" }, { status: 400 });
      const slug = toSlug(raw.slug);
      if (!slug) return NextResponse.json({ error: "slug is invalid" }, { status: 400 });
      if (existingAll.some((s) => s.slug === slug && s.id !== id)) return NextResponse.json({ error: `Service with slug "${slug}" already exists` }, { status: 409 });
      updates.slug = slug;
    }
    if ("priceCents" in raw) {
      if (raw.priceCents !== null && (typeof raw.priceCents !== "number" || !Number.isInteger(raw.priceCents) || raw.priceCents < 0)) {
        return NextResponse.json({ error: "priceCents must be a non-negative integer or null" }, { status: 400 });
      }
      updates.priceCents = raw.priceCents as number | null;
    }
    if ("featured" in raw) {
      if (typeof raw.featured !== "boolean") return NextResponse.json({ error: "featured must be a boolean" }, { status: 400 });
      updates.featured = raw.featured;
    }
    const entries = Object.entries(updates);
    if (entries.length === 0) return NextResponse.json({ service: current });
    const setClauses = entries.map(([col], idx) => `"${col}" = $${idx + 1}`);
    const values = [...entries.map(([, val]) => val), id];
    const res = await getPool().query(`UPDATE "Service" SET ${setClauses.join(", ")} WHERE "id" = $${values.length} RETURNING *`, values);
    if (!res.rows[0]) return NextResponse.json({ error: "Service not found" }, { status: 404 });
    return NextResponse.json({ service: res.rows[0] });
  } catch (err) {
    console.error("Failed to update service:", err);
    return NextResponse.json({ error: "Failed to update service" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid service id" }, { status: 400 });
    const current = (await db.orm.public.Service.all()).find((s) => s.id === id);
    if (!current) return NextResponse.json({ error: "Service not found" }, { status: 404 });
    const res = await getPool().query('DELETE FROM "Service" WHERE "id" = $1 RETURNING "id"', [id]);
    if (res.rowCount === 0) return NextResponse.json({ error: "Service not found" }, { status: 404 });
    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    console.error("Failed to delete service:", err);
    return NextResponse.json({ error: "Failed to delete service" }, { status: 500 });
  }
}
