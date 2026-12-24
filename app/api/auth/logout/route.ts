import { NextResponse } from "next/server";
import { createLogoutCookie } from "@/lib/auth";

export async function POST() {
  return NextResponse.json({ loggedOut: true }, {
    status: 200,
    headers: { "Set-Cookie": createLogoutCookie() },
  });
}
