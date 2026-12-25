import { NextResponse } from "next/server";
import { createLogoutCookie, getSessionUser, invalidateUserSessions } from "@/lib/auth";
import { getClientIp, validateOrigin } from "@/lib/security";

export async function POST(request: Request) {
  const originError = validateOrigin(request);
  if (originError) return originError;
  const user = await getSessionUser(request);
  if (user) {
    await invalidateUserSessions(user.id);
    console.info("logout", { userId: user.id, ip: getClientIp(request) });
  }
  return NextResponse.json({ loggedOut: true }, {
    status: 200,
    headers: { "Set-Cookie": createLogoutCookie() },
  });
}
