import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { clearSessionCookie, getAuthService, SESSION_COOKIE_NAME } from "@/lib/server";

export async function POST() {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  if (token) {
    const auth = await getAuthService();
    await auth.logout(token);
  }
  return clearSessionCookie(NextResponse.json({ ok: true }));
}
