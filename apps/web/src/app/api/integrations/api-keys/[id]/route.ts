import { revokeApiKey } from "@facturai/db";
import { NextResponse } from "next/server";
import { getAuthenticatedContext } from "@/lib/server";

export async function DELETE(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthenticatedContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }

  const { id } = await context.params;
  const revoked = await revokeApiKey(ctx.db, ctx.session.emisorId, id);
  if (!revoked) {
    return NextResponse.json({ error: "API key no encontrada." }, { status: 404 });
  }

  return NextResponse.json({ ok: true });
}
