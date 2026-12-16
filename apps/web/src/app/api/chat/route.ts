import { runFacturaiAgent } from "@facturai/agent";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/server";

const ChatRequestSchema = z.object({
  messages: z
    .array(
      z.object({
        role: z.enum(["user", "assistant"]),
        content: z.string().min(1).max(4000),
      }),
    )
    .min(1)
    .max(40),
});

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext(request);
    if (!ctx) {
      return NextResponse.json({ error: "Iniciá sesión para usar el agente." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = ChatRequestSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: "Formato de mensajes inválido.", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const result = await runFacturaiAgent({
      store: ctx.repo,
      messages: parsed.data.messages,
    });

    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error inesperado en el agente.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
