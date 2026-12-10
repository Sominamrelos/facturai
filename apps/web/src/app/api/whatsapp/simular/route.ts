import { handleWhatsAppEvent, InMemoryWhatsAppSender } from "@facturai/whatsapp";
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  getAuthenticatedContext,
  getDbHandle,
  getRealArcaClient,
  getRuntimeInfo,
} from "@/lib/server";

const SimulateSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("text"),
    text: z.string().min(1),
  }),
  z.object({
    kind: z.literal("button_reply"),
    buttonId: z.string().min(1),
    buttonTitle: z.string().default(""),
  }),
]);

/**
 * Ejecuta el mismo handler del webhook de Meta WhatsApp Cloud API contra PostgreSQL
 * para probar el flujo completo (texto → botones interactivos → confirmación sin LLM → PDF)
 * antes de activar credenciales de Meta Business.
 */
export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext();
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = SimulateSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Evento simulado inválido." }, { status: 400 });
    }

    const [{ db }, arcaClient, runtime] = await Promise.all([
      getDbHandle(),
      getRealArcaClient(),
      getRuntimeInfo(),
    ]);

    const sender = new InMemoryWhatsAppSender();
    const from = ctx.session.emisor.whatsappPhone ?? "5491155550101";
    const nowTs = String(Math.floor(Date.now() / 1000));

    const event =
      parsed.data.kind === "text"
        ? {
            kind: "text" as const,
            messageId: `sim-${Date.now()}`,
            from,
            profileName: ctx.session.user.nombre,
            text: parsed.data.text,
            timestamp: nowTs,
          }
        : {
            kind: "button_reply" as const,
            messageId: `sim-${Date.now()}`,
            from,
            profileName: ctx.session.user.nombre,
            buttonId: parsed.data.buttonId,
            buttonTitle: parsed.data.buttonTitle,
            timestamp: nowTs,
          };

    const result = await handleWhatsAppEvent({
      event,
      db,
      sender,
      emisorIdOverride: ctx.session.emisorId,
      arcaClient,
      isProduction: runtime.arcaMode === "arca-produccion",
    });

    return NextResponse.json({
      ...result,
      outbound: sender.sent,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error simulando WhatsApp.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
