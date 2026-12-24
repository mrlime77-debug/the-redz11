import { NextResponse } from "next/server";
import { db } from "../../../prisma/db";
import { requireAdmin } from "@/lib/auth";

function toSlug(input: string): string {
  return input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export async function GET() {
  try {
    const services = await db.orm.public.Service.all();
    return NextResponse.json({ services });
  } catch (err) {
    console.error("Failed to fetch services:", err);
    return NextResponse.json({ error: "Failed to fetch services" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const authorized = await requireAdmin(request);
  if (authorized instanceof NextResponse) return authorized;
  try {
    const body = await request.json().catch(() => null);
    if (!body || typeof body !== "object") {
      return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
    }

    const raw = body as Record<string, unknown>;
    const title = typeof raw.title === "string" ? raw.title.trim() : "";
    const summary = typeof raw.summary === "string" ? raw.summary.trim() : "";
    const slugInput = typeof raw.slug === "string" && raw.slug.trim() ? raw.slug : title;
    const slug = toSlug(slugInput);

    if (!title) {
      return NextResponse.json({ error: "title is required" }, { status: 400 });
    }
    if (!slug) {
      return NextResponse.json({ error: "slug is required" }, { status: 400 });
    }
    if (!summary) {
      return NextResponse.json({ error: "summary is required" }, { status: 400 });
    }

    const priceCents =
      typeof raw.priceCents === "number" && Number.isInteger(raw.priceCents) && raw.priceCents >= 0
        ? raw.priceCents
        : null;
    if (priceCents === null) {
      return NextResponse.json(
        { error: "priceCents must be a non-negative integer" },
        { status: 400 }
      );
    }

    const featured = typeof raw.featured === "boolean" ? raw.featured : false;

    const existing = await db.orm.public.Service.all();
    if (existing.some((s) => s.slug === slug)) {
      return NextResponse.json(
        { error: `Service with slug "${slug}" already exists` },
        { status: 409 }
      );
    }

    const created = await db.orm.public.Service.create({
      slug,
      title,
      summary,
      priceCents,
      featured,
    });

    return NextResponse.json({ service: created }, { status: 201 });
  } catch (err) {
    console.error("Failed to create service:", err);
    return NextResponse.json({ error: "Failed to create service" }, { status: 500 });
  }
}
