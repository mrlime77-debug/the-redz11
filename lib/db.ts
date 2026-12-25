import { Pool } from "pg";

export function createSecurePool(connectionString: string): Pool {
  const isLocal = /(?:localhost|127\.0\.0\.1|\[::1\])/i.test(connectionString);
  return new Pool({
    connectionString,
    ...(isLocal ? {} : { ssl: { rejectUnauthorized: true } }),
  });
}
