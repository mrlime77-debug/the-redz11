import { NextResponse } from "next/server";
import { z } from "zod";

export function safeRelativeRedirect(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}

type WindowEntry = { count: number; resetAt: number };
const windows = new Map<string, WindowEntry>();
const loginFailures = new Map<string, { count: number; lockedUntil: number }>();

export function getClientIp(request: Request): string {
  return request.headers.get("x-forwarded-for")?.split(",")[0]?.trim()
    ?? request.headers.get("x-real-ip")
    ?? "unknown";
}

export function validateOrigin(request: Request): NextResponse | null {
  const origin = request.headers.get("origin");
  if (!origin) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  const configured = (process.env["ALLOWED_ORIGINS"] ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean);
  const allowed = new Set([
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    ...configured,
  ]);
  if (!allowed.has(origin)) {
    return NextResponse.json({ error: "Invalid origin" }, { status: 403 });
  }
  return null;
}

export function rateLimit(
  key: string,
  limit: number,
  windowMs: number
): NextResponse | null {
  const now = Date.now();
  const entry = windows.get(key);
  if (!entry || entry.resetAt <= now) {
    windows.set(key, { count: 1, resetAt: now + windowMs });
    return null;
  }
  entry.count += 1;
  if (entry.count > limit) {
    const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
    return NextResponse.json(
      { error: "Too many requests" },
      { status: 429, headers: { "Retry-After": String(retryAfter) } }
    );
  }
  return null;
}

export function checkLoginLockout(key: string): NextResponse | null {
  const entry = loginFailures.get(key);
  if (!entry) return null;
  if (entry.lockedUntil > Date.now()) {
    const retryAfter = Math.max(1, Math.ceil((entry.lockedUntil - Date.now()) / 1000));
    return NextResponse.json(
      { error: "Invalid credentials" },
      { status: 429, headers: { "Retry-After": String(retryAfter) } }
    );
  }
  if (entry.lockedUntil && entry.lockedUntil <= Date.now()) loginFailures.delete(key);
  return null;
}

export function recordLoginFailure(key: string): void {
  const entry = loginFailures.get(key) ?? { count: 0, lockedUntil: 0 };
  entry.count += 1;
  if (entry.count >= 5) {
    entry.lockedUntil = Date.now() + 15 * 60 * 1000;
  }
  loginFailures.set(key, entry);
}

export function clearLoginFailures(key: string): void {
  loginFailures.delete(key);
}

export async function parseJsonStrict<T extends z.ZodType>(
  request: Request,
  schema: T
): Promise<{ data: z.infer<T> } | { response: NextResponse }> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return { response: NextResponse.json({ error: "Invalid JSON body" }, { status: 400 }) };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return {
      response: NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid request body" },
        { status: 400 }
      ),
    };
  }
  return { data: parsed.data };
}
