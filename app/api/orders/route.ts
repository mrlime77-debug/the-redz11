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

type OrderInputItem = { productId: number; quantity: number };

export async function GET(request: Request) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  try {
    const orders = await db.orm.public.Order.all();
    return NextResponse.json({ orders });
  } catch (err) {
    console.error("Failed to fetch orders:", err);
    return NextResponse.json({ error: "Failed to fetch orders" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  let client;
  try {
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    const raw = body as Record<string, unknown>;
    const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
    if (!email || !email.includes("@")) return NextResponse.json({ error: "valid email is required" }, { status: 400 });

    let userId: number | null = null;
    if ("userId" in raw && raw.userId !== null && raw.userId !== undefined) {
      if (typeof raw.userId !== "number" || !Number.isInteger(raw.userId) || raw.userId <= 0) {
        return NextResponse.json({ error: "userId must be a positive integer" }, { status: 400 });
      }
      userId = raw.userId;
    }

    if (!Array.isArray(raw.items) || raw.items.length === 0) {
      return NextResponse.json({ error: "items must be a non-empty array" }, { status: 400 });
    }
    const items: OrderInputItem[] = [];
    for (const entry of raw.items) {
      if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
        return NextResponse.json({ error: "each item must be an object" }, { status: 400 });
      }
      const item = entry as Record<string, unknown>;
      if (typeof item.productId !== "number" || !Number.isInteger(item.productId) || item.productId <= 0) {
        return NextResponse.json({ error: "item.productId must be a positive integer" }, { status: 400 });
      }
      if (typeof item.quantity !== "number" || !Number.isInteger(item.quantity) || item.quantity <= 0) {
        return NextResponse.json({ error: "item.quantity must be a positive integer" }, { status: 400 });
      }
      items.push({ productId: item.productId, quantity: item.quantity });
    }

    client = await getPool().connect();
    await client.query("BEGIN");

    let totalCents = 0;
    const pricedItems: Array<{ productId: number; quantity: number; priceCents: number }> = [];

    for (const item of items) {
      const prodRes = await client.query(
        'SELECT "id", "priceCents", "stock", "active" FROM "Product" WHERE "id" = $1 FOR UPDATE',
        [item.productId]
      );
      const product = prodRes.rows[0] as { id: number; priceCents: number; stock: number; active: boolean } | undefined;
      if (!product) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: `Product ${item.productId} not found` }, { status: 404 });
      }
      if (!product.active) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: `Product ${item.productId} is inactive` }, { status: 409 });
      }
      if (product.stock < item.quantity) {
        await client.query("ROLLBACK");
        return NextResponse.json({ error: `Insufficient stock for product ${item.productId}` }, { status: 409 });
      }
      await client.query('UPDATE "Product" SET "stock" = "stock" - $1, "updatedAt" = NOW() WHERE "id" = $2', [item.quantity, item.productId]);
      totalCents += product.priceCents * item.quantity;
      pricedItems.push({ productId: item.productId, quantity: item.quantity, priceCents: product.priceCents });
    }

    const orderRes = await client.query(
      'INSERT INTO "Order" ("userId", "email", "status", "totalCents", "createdAt", "updatedAt") VALUES ($1, $2, $3, $4, NOW(), NOW()) RETURNING *',
      [userId, email, "PENDING", totalCents]
    );
    const order = orderRes.rows[0];

    for (const p of pricedItems) {
      await client.query(
        'INSERT INTO "OrderItem" ("orderId", "productId", "quantity", "priceCents") VALUES ($1, $2, $3, $4)',
        [order.id, p.productId, p.quantity, p.priceCents]
      );
    }

    await client.query("COMMIT");
    return NextResponse.json({ order, items: pricedItems }, { status: 201 });
  } catch (err) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch {}
    }
    console.error("Failed to create order:", err);
    return NextResponse.json({ error: "Failed to create order" }, { status: 500 });
  } finally {
    client?.release();
  }
}