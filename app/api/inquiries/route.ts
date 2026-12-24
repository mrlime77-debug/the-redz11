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

export async function GET(request: Request) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  try {
    const inquiries = await db.orm.public.Inquiry.all();
    return NextResponse.json({ inquiries });
  } catch (err) {
    console.error("Failed to fetch inquiries:", err);
    return NextResponse.json({ error: "Failed to fetch inquiries" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  try {
    let body: unknown;
    try { body = await request.json(); } catch { return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }); }
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "Request body must be a JSON object" }, { status: 400 });
    }
    const raw = body as Record<string, unknown>;
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
    const message = typeof raw.message === "string" ? raw.message.trim() : "";
    if (!name) return NextResponse.json({ error: "name is required" }, { status: 400 });
    if (!email || !email.includes("@")) return NextResponse.json({ error: "valid email is required" }, { status: 400 });
    if (!message) return NextResponse.json({ error: "message is required" }, { status: 400 });

    let serviceId: number | null = null;
    if ("serviceId" in raw && raw.serviceId !== null && raw.serviceId !== undefined) {
      if (typeof raw.serviceId !== "number" || !Number.isInteger(raw.serviceId) || raw.serviceId <= 0) {
        return NextResponse.json({ error: "serviceId must be a positive integer" }, { status: 400 });
      }
      const services = await db.orm.public.Service.all();
      if (!services.some((s) => s.id === raw.serviceId)) {
        return NextResponse.json({ error: "Referenced service not found" }, { status: 404 });
      }
      serviceId = raw.serviceId;
    }

    const res = await getPool().query(
      'INSERT INTO "Inquiry" ("name", "email", "message", "serviceId", "createdAt") VALUES ($1, $2, $3, $4, NOW()) RETURNING *',
      [name, email, message, serviceId]
    );
    return NextResponse.json({ inquiry: res.rows[0] }, { status: 201 });
  } catch (err) {
    console.error("Failed to create inquiry:", err);
    return NextResponse.json({ error: "Failed to create inquiry" }, { status: 500 });
  }
}