import { NextResponse } from "next/server";
import { Pool, PoolClient } from "pg";
import { requireAdmin } from "@/lib/auth";

type RouteContext = { params: Promise<{ id: string }> };
const globalForPg = globalThis as unknown as { pgPool?: Pool };

const ALLOWED_STATUSES = new Set(["PENDING", "PAID", "FULFILLED", "CANCELLED"]);

function getPool(): Pool {
  if (!globalForPg.pgPool) {
    const connectionString = process.env["DATABASE_URL"];
    if (!connectionString) throw new Error("DATABASE_URL is not configured");
    globalForPg.pgPool = new Pool({ connectionString });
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
    if (!id) return NextResponse.json({ error: "Invalid order id" }, { status: 400 });

    const pool = getPool();
    const orderRes = await pool.query('SELECT * FROM "Order" WHERE "id" = $1', [id]);
    const order = orderRes.rows[0];
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });

    const itemsRes = await pool.query(
      'SELECT "id", "orderId", "productId", "quantity", "priceCents" FROM "OrderItem" WHERE "orderId" = $1 ORDER BY "id" ASC',
      [id]
    );
    return NextResponse.json({ order, items: itemsRes.rows });
  } catch (err) {
    console.error("Failed to fetch order:", err);
    return NextResponse.json({ error: "Failed to fetch order" }, { status: 500 });
  }
}

export async function PATCH(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  let client;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid order id" }, { status: 400 });

    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    const raw = body as Record<string, unknown>;
    const status = typeof raw.status === "string" ? raw.status.trim().toUpperCase() : "";
    if (!ALLOWED_STATUSES.has(status)) {
      return NextResponse.json({ error: "status must be one of PENDING, PAID, FULFILLED, CANCELLED" }, { status: 400 });
    }

    client = await getPool().connect();
    await client.query("BEGIN");

    const currentRes = await client.query('SELECT * FROM "Order" WHERE "id" = $1 FOR UPDATE', [id]);
    const current = currentRes.rows[0] as { id: number; status: string } | undefined;
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    if (current.status !== status) {
      if (status === "CANCELLED" && current.status !== "CANCELLED") {
        const itemsRes = await client.query(
          'SELECT "productId", "quantity" FROM "OrderItem" WHERE "orderId" = $1',
          [id]
        );
        for (const item of itemsRes.rows as Array<{ productId: number; quantity: number }>) {
          await client.query(
            'UPDATE "Product" SET "stock" = "stock" + $1, "updatedAt" = NOW() WHERE "id" = $2',
            [item.quantity, item.productId]
          );
        }
      }
      await client.query('UPDATE "Order" SET "status" = $1, "updatedAt" = NOW() WHERE "id" = $2', [status, id]);
    }

    const updatedRes = await client.query('SELECT * FROM "Order" WHERE "id" = $1', [id]);
    await client.query("COMMIT");
    return NextResponse.json({ order: updatedRes.rows[0] });
  } catch (err) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch {}
    }
    console.error("Failed to update order:", err);
    return NextResponse.json({ error: "Failed to update order" }, { status: 500 });
  } finally {
    client?.release();
  }
}

export async function DELETE(request: Request, context: RouteContext) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  let client: PoolClient | undefined;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid order id" }, { status: 400 });

    client = await getPool().connect();
    await client.query("BEGIN");
    const currentRes = await client.query(
      'SELECT "id", "status" FROM "Order" WHERE "id" = $1 FOR UPDATE',
      [id]
    );
    const current = currentRes.rows[0] as { id: number; status: string } | undefined;
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }

    if (current.status !== "CANCELLED") {
      const itemsRes = await client.query(
        'SELECT "productId", "quantity" FROM "OrderItem" WHERE "orderId" = $1',
        [id]
      );
      for (const item of itemsRes.rows as Array<{ productId: number; quantity: number }>) {
        await client.query(
          'UPDATE "Product" SET "stock" = "stock" + $1, "updatedAt" = NOW() WHERE "id" = $2',
          [item.quantity, item.productId]
        );
      }
    }

    await client.query('DELETE FROM "Order" WHERE "id" = $1', [id]);
    await client.query("COMMIT");
    return NextResponse.json({ deleted: true, id });
  } catch (err) {
    if (client) {
      try { await client.query("ROLLBACK"); } catch {}
    }
    console.error("Failed to delete order:", err);
    return NextResponse.json({ error: "Failed to delete order" }, { status: 500 });
  } finally {
    client?.release();
  }
}