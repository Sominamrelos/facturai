import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/server";

const VincularSchema = z.object({
  phone: z.string().nullable(),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = VincularSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Formato de teléfono inválido." }, { status: 400 });
    }

    const normalized = await ctx.repo.setWhatsAppPhone(
      parsed.data.phone && parsed.data.phone.trim() ? parsed.data.phone.trim() : null,
    );

    return NextResponse.json({ ok: true, whatsappPhone: normalized });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo guardar el número.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
