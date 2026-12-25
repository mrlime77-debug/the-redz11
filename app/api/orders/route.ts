import { NextResponse } from "next/server";
import { Pool } from "pg";
import { createSecurePool } from "@/lib/db";
import { db } from "@/prisma/db";
import { requireAdmin } from "@/lib/auth";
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
  const originError = validateOrigin(request);
  if (originError) return originError;
  const ipLimit = rateLimit(`order-create:ip:${getClientIp(request)}`, 10, 15 * 60 * 1000);
  if (ipLimit) return ipLimit;
  try {
    const parsed = await parseJsonStrict(request, z.object({
      email: z.string().trim().email("valid email is required"),
      userId: z.number().int().positive().nullable().optional(),
      items: z.array(z.object({
        productId: z.number().int().positive(),
        quantity: z.number().int().positive(),
      }).strict()).min(1, "items must be a non-empty array"),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const raw = parsed.data;
    const email = raw.email.toLowerCase();
    const userId = raw.userId ?? null;
    const items: OrderInputItem[] = raw.items;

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