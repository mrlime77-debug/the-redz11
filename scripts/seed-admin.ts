import "dotenv/config";
import { randomBytes, scryptSync } from "node:crypto";
import { Pool } from "pg";
import { createSecurePool } from "../lib/db";

function fail(message: string): never {
  console.error(`Admin bootstrap failed: ${message}`);
  process.exit(1);
}

function getRequired(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) fail(`Missing required environment variable: ${name}`);
  return value;
}

if (process.env["ALLOW_ADMIN_BOOTSTRAP"] !== "1") {
  fail("ALLOW_ADMIN_BOOTSTRAP=1 is required");
}

const connectionString = getRequired("DATABASE_URL");
const email = getRequired("ADMIN_EMAIL").toLowerCase();
const username = getRequired("ADMIN_USERNAME");
const name = getRequired("ADMIN_NAME");
const password = getRequired("ADMIN_PASSWORD");

if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
  fail("ADMIN_EMAIL must be a valid email address");
}
if (password.length < 8) {
  fail("ADMIN_PASSWORD must be at least 8 characters");
}

const salt = randomBytes(16).toString("hex");
const derivedKey = scryptSync(password, salt, 64);
const passwordHash = `scrypt$${salt}$${derivedKey.toString("hex")}`;

const pool = createSecurePool(connectionString);

try {
  const result = await pool.query(
    `INSERT INTO "User"
      ("email", "username", "name", "passwordHash", "role", "createdAt", "updatedAt")
     VALUES ($1, $2, $3, $4, 'ADMIN', NOW(), NOW())
     ON CONFLICT ("email") DO UPDATE SET
      "username" = EXCLUDED."username",
      "name" = EXCLUDED."name",
      "passwordHash" = EXCLUDED."passwordHash",
      "role" = 'ADMIN',
      "updatedAt" = NOW()
     RETURNING "id", "email", "username", "name", "role"`,
    [email, username, name, passwordHash]
  );
  const user = result.rows[0] as {
    id: number;
    email: string;
    username: string | null;
    name: string | null;
    role: "ADMIN";
  };
  console.log(`Admin bootstrapped: ${user.email} (id ${user.id}, role ${user.role})`);
} catch (error) {
  console.error("Admin bootstrap failed:", error instanceof Error ? error.message : "Database error");
  process.exitCode = 1;
} finally {
  await pool.end();
}
