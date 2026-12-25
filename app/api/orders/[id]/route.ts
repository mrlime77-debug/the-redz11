import { NextResponse } from "next/server";
import { Pool, PoolClient } from "pg";
import { createSecurePool } from "@/lib/db";
import { getSessionUser } from "@/lib/auth";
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

export async function GET(request: Request, context: RouteContext) {
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid order id" }, { status: 400 });

    const pool = getPool();
    const orderRes = await pool.query('SELECT * FROM "Order" WHERE "id" = $1', [id]);
    const order = orderRes.rows[0];
    if (!order) return NextResponse.json({ error: "Order not found" }, { status: 404 });
    const sessionUser = await getSessionUser(request);
    if (!sessionUser) return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    if (sessionUser.role !== "ADMIN" && order.userId !== sessionUser.id) {
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }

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
  const originError = validateOrigin(request);
  if (originError) return originError;
  let client;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
    const parsed = await parseJsonStrict(request, z.object({
      status: z.enum(["PENDING", "PAID", "FULFILLED", "CANCELLED"]),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const status = parsed.data.status;

    client = await getPool().connect();
    await client.query("BEGIN");

    const currentRes = await client.query('SELECT * FROM "Order" WHERE "id" = $1 FOR UPDATE', [id]);
    const current = currentRes.rows[0] as { id: number; status: string; userId: number | null } | undefined;
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    const sessionUser = await getSessionUser(request);
    if (!sessionUser) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Authentication required" }, { status: 401 });
    }
    if (sessionUser.role !== "ADMIN" && current.userId !== sessionUser.id) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
    }
    if (sessionUser.role !== "ADMIN" && status !== "CANCELLED") {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Users may only cancel their own orders" }, { status: 403 });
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
  const originError = validateOrigin(request);
  if (originError) return originError;
  let client: PoolClient | undefined;
  try {
    const id = parseId((await context.params).id);
    if (!id) return NextResponse.json({ error: "Invalid order id" }, { status: 400 });
    const sessionUser = await getSessionUser(request);
    if (!sessionUser) return NextResponse.json({ error: "Authentication required" }, { status: 401 });

    client = await getPool().connect();
    await client.query("BEGIN");
    const currentRes = await client.query(
      'SELECT "id", "status", "userId" FROM "Order" WHERE "id" = $1 FOR UPDATE',
      [id]
    );
    const current = currentRes.rows[0] as { id: number; status: string; userId: number | null } | undefined;
    if (!current) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Order not found" }, { status: 404 });
    }
    if (sessionUser.role !== "ADMIN" && current.userId !== sessionUser.id) {
      await client.query("ROLLBACK");
      return NextResponse.json({ error: "Access denied" }, { status: 403 });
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