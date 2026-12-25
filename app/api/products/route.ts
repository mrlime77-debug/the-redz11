import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { db } from "@/prisma/db";
import { requireAdmin } from "@/lib/auth";
import { z } from "zod";
import { parseJsonStrict, validateOrigin } from "@/lib/security";

const globalForPg = globalThis as unknown as { pgPool?: Pool };

function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = createSecurePool(connectionString);
  }
  return globalForPg.pgPool;
}

function toSlug(input: string): string {
  return input.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

export async function GET() {
  try {
    const products = await db.orm.public.Product.all();
    return NextResponse.json({ products });
  } catch (err) {
    console.error("Failed to fetch products:", err);
    return NextResponse.json({ error: "Failed to fetch products" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const parsed = await parseJsonStrict(request, z.object({
      title: z.string().trim().min(1),
      slug: z.string().trim().optional(),
      description: z.string().trim().optional(),
      summary: z.string().trim().optional(),
      priceCents: z.number().int().nonnegative(),
      stock: z.number().int().nonnegative().optional(),
      active: z.boolean().optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const raw = parsed.data;
    const title = raw.title;
    const slug = raw.slug ? toSlug(raw.slug) : toSlug(title);
    const priceCents = raw.priceCents;
    const existing = await db.orm.public.Product.all();
    if (existing.some((p) => p.slug === slug)) {
      return NextResponse.json({ error: `Product with slug "${slug}" already exists` }, { status: 409 });
    }
    const description = (raw.description ?? raw.summary ?? "").trim();
    const stock = raw.stock ?? 0;
    const active = raw.active ?? true;
    const res = await getPool().query(
      'INSERT INTO "Product" ("title", "slug", "description", "priceCents", "stock", "active", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, $5, $6, NOW(), NOW()) RETURNING *',
      [title, slug, description, priceCents, stock, active]
    );
    return NextResponse.json({ product: res.rows[0] }, { status: 201 });
  } catch (err) {
    console.error("Failed to create product:", err);
    return NextResponse.json({ error: "Failed to create product" }, { status: 500 });
  }
}
