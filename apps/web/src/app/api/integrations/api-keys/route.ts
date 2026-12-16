import { createApiKey } from "@facturai/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/server";

const CreateKeySchema = z.object({
  nombre: z.string().min(2, "Ingresá un nombre para la API key (ej. n8n).").max(80),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext(request);
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = CreateKeySchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Nombre inválido." },
        { status: 400 },
      );
    }

    const apiKey = await createApiKey(ctx.db, ctx.session.emisorId, parsed.data.nombre);
    return NextResponse.json({ apiKey }, { status: 201 });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo crear la API key.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
