import {
  getWebhookConfig,
  listApiKeys,
  listWebhookDeliveries,
  setWebhookConfig,
} from "@facturai/db";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/server";

const SaveWebhookSchema = z.object({
  webhookUrl: z.string().nullable(),
  webhookSecret: z.string().nullable().optional(),
});

export async function GET(request: Request) {
  const ctx = await getAuthenticatedContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }

  const [webhook, apiKeys, deliveries] = await Promise.all([
    getWebhookConfig(ctx.db, ctx.session.emisorId),
    listApiKeys(ctx.db, ctx.session.emisorId),
    listWebhookDeliveries(ctx.db, ctx.session.emisorId, 15),
  ]);

  return NextResponse.json({ webhook, apiKeys, deliveries });
}

export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext(request);
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = SaveWebhookSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json({ error: "Configuración de webhook inválida." }, { status: 400 });
    }

    const webhook = await setWebhookConfig(ctx.db, ctx.session.emisorId, parsed.data);
    return NextResponse.json({ webhook });
  } catch (err) {
    const message = err instanceof Error ? err.message : "No se pudo guardar el webhook.";
    return NextResponse.json({ error: message }, { status: 400 });
  }
}
