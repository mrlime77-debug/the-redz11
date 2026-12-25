import { NextResponse } from "next/server";
import { db } from "../../../prisma/db";
import { requireAdmin } from "@/lib/auth";
import { z } from "zod";
import { parseJsonStrict, validateOrigin } from "@/lib/security";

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
  const originError = validateOrigin(request);
  if (originError) return originError;
  try {
    const parsed = await parseJsonStrict(request, z.object({
      title: z.string().trim().min(1),
      summary: z.string().trim().min(1),
      slug: z.string().trim().optional(),
      priceCents: z.number().int().nonnegative().nullable(),
      featured: z.boolean().optional(),
    }).strict());
    if ("response" in parsed) return parsed.response;
    const raw = parsed.data;
    const title = raw.title;
    const summary = raw.summary;
    const slugInput = raw.slug ?? title;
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

    const priceCents = raw.priceCents;
    const featured = raw.featured ?? false;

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
