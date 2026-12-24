import { NextResponse } from "next/server";
import { db } from "../../../prisma/db";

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
    const message = err instanceof Error ? err.message : "Database query failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function POST(request: Request) {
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
    const message = err instanceof Error ? err.message : "Failed to create service";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
