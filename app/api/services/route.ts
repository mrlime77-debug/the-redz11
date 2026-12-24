import { NextResponse } from "next/server";
import { db } from "../../../prisma/db";

export async function GET() {
  try {
    const services = await db.orm.public.Service.all();
    return NextResponse.json({ services });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Database query failed";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
