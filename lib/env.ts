export function getRequiredEnv(key: string): string {
  const value = process.env[key];
  if (!value) {
    throw new Error(`Missing required environment variable: ${key}`);
  }
  return value;
}

const authSessionSecret = process.env["AUTH_SESSION_SECRET"];
if (!authSessionSecret || authSessionSecret.length < 32) {
  throw new Error("AUTH_SESSION_SECRET must be set and contain at least 32 characters");
}

export const AUTH_SESSION_SECRET = authSessionSecret;
export const SESSION_IDLE_TIMEOUT_MS =
  (Number(process.env["SESSION_IDLE_WINDOW_HOURS"] ?? "24") || 24) * 60 * 60 * 1000;
