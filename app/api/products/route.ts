import { NextResponse } from "next/server";
import { Pool } from "pg";
import { db } from "@/prisma/db";
import { requireAdmin } from "@/lib/auth";

const globalForPg = globalThis as unknown as { pgPool?: Pool };

function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = new Pool({ connectionString });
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
  try {
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    const raw = body as Record<string, unknown>;
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    const slug = typeof raw.slug === "string" ? toSlug(raw.slug) : toSlug(title);
    const priceCents = raw.priceCents;
    if (!title) return NextResponse.json({ error: "title is required" }, { status: 400 });
    if (!slug) return NextResponse.json({ error: "slug is invalid" }, { status: 400 });
    if (typeof priceCents !== "number" || !Number.isInteger(priceCents) || priceCents < 0) {
      return NextResponse.json({ error: "priceCents must be a non-negative integer" }, { status: 400 });
    }
    const existing = await db.orm.public.Product.all();
    if (existing.some((p) => p.slug === slug)) {
      return NextResponse.json({ error: `Product with slug "${slug}" already exists` }, { status: 409 });
    }
    const rawDesc = typeof raw.description === "string" ? raw.description : typeof raw.summary === "string" ? raw.summary : "";
    const description = rawDesc.trim();
    const stock = typeof raw.stock === "number" && Number.isInteger(raw.stock) && raw.stock >= 0 ? raw.stock : 0;
    const active = typeof raw.active === "boolean" ? raw.active : true;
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
