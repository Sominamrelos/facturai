import { NextResponse } from "next/server";
import { getCurrentSession } from "@/lib/server";

export async function GET() {
  const session = await getCurrentSession();
  if (!session) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }
  return NextResponse.json({
    user: session.user,
    emisor: session.emisor,
  });
}
