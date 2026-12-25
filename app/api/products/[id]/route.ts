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
    if (!id) return NextResponse.json({ error: "Invalid product id" }, { status: 400 });
    const product = (await db.orm.public.Product.all()).find((p) => p.id === id);
    if (!product) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    return NextResponse.json({ product });
  } catch (err) {
    console.error("Failed to fetch product:", err);
    return NextResponse.json({ error: "Failed to fetch product" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid product id" }, { status: 400 });
    const parsed = await parseJsonStrict(request, z.object({
      title: z.string().trim().min(1).optional(),
      description: z.string().optional(),
      slug: z.string().trim().optional(),
      priceCents: z.number().int().nonnegative().optional(),
      stock: z.number().int().nonnegative().optional(),
      active: z.boolean().optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const existingAll = await db.orm.public.Product.all();
    const current = existingAll.find((p) => p.id === id);
    if (!current) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    const raw = parsed.data;
    const updates: Record<string, string | number | boolean> = {};
    if ("title" in raw) {
      if (typeof raw.title !== "string" || !raw.title.trim()) return NextResponse.json({ error: "title must be a non-empty string" }, { status: 400 });
      updates.title = raw.title.trim();
    }
    if ("description" in raw) {
      if (typeof raw.description !== "string") return NextResponse.json({ error: "description must be a string" }, { status: 400 });
      updates.description = raw.description.trim();
    }
    if ("slug" in raw) {
      if (typeof raw.slug !== "string") return NextResponse.json({ error: "slug must be a string" }, { status: 400 });
      const slug = toSlug(raw.slug);
      if (!slug) return NextResponse.json({ error: "slug is invalid" }, { status: 400 });
      if (existingAll.some((p) => p.slug === slug && p.id !== id)) return NextResponse.json({ error: `Product with slug "${slug}" already exists` }, { status: 409 });
      updates.slug = slug;
    }
    if ("priceCents" in raw && (typeof raw.priceCents !== "number" || !Number.isInteger(raw.priceCents) || raw.priceCents < 0)) {
      return NextResponse.json({ error: "priceCents must be a non-negative integer" }, { status: 400 });
    } else if ("priceCents" in raw) {
      updates.priceCents = raw.priceCents as number;
    }
    if ("stock" in raw && (typeof raw.stock !== "number" || !Number.isInteger(raw.stock) || raw.stock < 0)) {
      return NextResponse.json({ error: "stock must be a non-negative integer" }, { status: 400 });
    } else if ("stock" in raw) {
      updates.stock = raw.stock as number;
    }
    if ("active" in raw) {
      if (typeof raw.active !== "boolean") return NextResponse.json({ error: "active must be a boolean" }, { status: 400 });
      updates.active = raw.active;
    }
    const entries = Object.entries(updates);
    if (entries.length === 0) return NextResponse.json({ product: current });
    const setClauses = [...entries.map(([col], idx) => `"${col}" = $${idx + 1}`), '"updatedAt" = NOW()'];
    const values = [...entries.map(([, val]) => val), id];
    const res = await getPool().query(`UPDATE "Product" SET ${setClauses.join(", ")} WHERE "id" = $${values.length} RETURNING *`, values);
    if (!res.rows[0]) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    return NextResponse.json({ product: res.rows[0] });
  } catch (err) {
    console.error("Failed to update product:", err);
    return NextResponse.json({ error: "Failed to update product" }, { status: 500 });
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid product id" }, { status: 400 });
    const current = (await db.orm.public.Product.all()).find((p) => p.id === id);
    if (!current) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    const res = await getPool().query('DELETE FROM "Product" WHERE "id" = $1 RETURNING "id"', [id]);
    if (res.rowCount === 0) return NextResponse.json({ error: "Product not found" }, { status: 404 });
    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    console.error("Failed to delete product:", err);
    return NextResponse.json({ error: "Failed to delete product" }, { status: 500 });
  }
}