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
  const originError = validateOrigin(request);
  if (originError) return originError;
  const ipLimit = rateLimit(`inquiry-create:ip:${getClientIp(request)}`, 5, 15 * 60 * 1000);
  if (ipLimit) return ipLimit;
  try {
    const parsed = await parseJsonStrict(request, z.object({
      name: z.string().trim().min(1),
      email: z.string().trim().email("valid email is required"),
      message: z.string().trim().min(1),
      serviceId: z.number().int().positive().nullable().optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const raw = parsed.data;
    const name = raw.name;
    const email = raw.email.toLowerCase();
    const message = raw.message;
    let serviceId = raw.serviceId ?? null;
    if (serviceId !== null) {
      const services = await db.orm.public.Service.all();
      if (!services.some((s) => s.id === serviceId)) {
        return NextResponse.json({ error: "Referenced service not found" }, { status: 404 });
      }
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