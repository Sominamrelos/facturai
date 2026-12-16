import { CBTE_TIPO, CONCEPTO, CONDICION_IVA_RECEPTOR, DOC_TIPO, MONEDA } from "@facturai/arca";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createApiKey,
  createFacturaiDb,
  listApiKeys,
  listWebhookDeliveries,
  revokeApiKey,
  seedDemoAccount,
  setWebhookConfig,
  TenantFacturaiRepository,
  validateApiKey,
  verifyOutgoingWebhookSignature,
  type DbHandle,
} from "../src/index";

let activeHandle: DbHandle | null = null;

afterEach(async () => {
  if (activeHandle) {
    await activeHandle.close();
    activeHandle = null;
  }
});

describe("@facturai/db integraciones n8n (API Keys + Webhooks firmados)", () => {
  it("crea, valida, lista y revoca API Keys acotadas al emisor", async () => {
    activeHandle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    const { emisorId } = await seedDemoAccount(activeHandle.db);

    const created = await createApiKey(activeHandle.db, emisorId, "n8n producción");
    expect(created.rawKey.startsWith("fai_live_")).toBe(true);
    expect(created.keyPrefix).toContain("fai_live_");

    // Validación exitosa y actualización de lastUsedAt
    const session = await validateApiKey(activeHandle.db, created.rawKey);
    expect(session?.emisorId).toBe(emisorId);
    expect(session?.user.email).toBe("demo@facturai.ar");

    const listed = await listApiKeys(activeHandle.db, emisorId);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.lastUsedAt).not.toBeNull();

    // Key inválida rechazada
    expect(await validateApiKey(activeHandle.db, "fai_live_invalida")).toBeNull();

    // Revocación invalida inmediatamente la key
    expect(await revokeApiKey(activeHandle.db, emisorId, created.id)).toBe(true);
    expect(await validateApiKey(activeHandle.db, created.rawKey)).toBeNull();
    expect(await listApiKeys(activeHandle.db, emisorId)).toHaveLength(0);
  });

  it("dispara webhook comprobante.emitido firmado HMAC-SHA256 hacia n8n al confirmar una factura", async () => {
    activeHandle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    const { emisorId } = await seedDemoAccount(activeHandle.db);

    const secret = "n8n-webhook-secret-2026";
    await setWebhookConfig(activeHandle.db, emisorId, {
      webhookUrl: "http://n8n:5678/webhook/facturai-emitido",
      webhookSecret: secret,
    });

    const received: Array<{ url: string; headers: Record<string, string>; body: string }> = [];
    const mockFetch = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      received.push({
        url: String(input),
        headers: (init?.headers as Record<string, string>) ?? {},
        body: String(init?.body ?? ""),
      });
      return new Response(JSON.stringify({ received: true }), { status: 200 });
    }) as unknown as typeof fetch;

    const repo = new TenantFacturaiRepository({
      db: activeHandle.db,
      emisorId,
      webhookFetch: mockFetch,
    });

    const borrador = await repo.crearBorrador({
      estado: "borrador",
      clase: "factura",
      letra: "C",
      cbteTipo: CBTE_TIPO.FACTURA_C,
      ptoVta: 3,
      concepto: CONCEPTO.PRODUCTOS,
      fechaEmision: "20261216",
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      preciosIncluyenIva: true,
      receptor: {
        nombre: "Cliente n8n",
        docTipo: DOC_TIPO.SIN_IDENTIFICAR,
        docNro: "0",
        condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
      },
      items: [{ descripcion: "Servicio automatizado", cantidad: 1, precioUnitario: 50000, alicuotaIvaId: 5 }],
      impNeto: 50000,
      impIVA: 0,
      impTotal: 50000,
    });

    const issued = await repo.confirmarYEmitir(borrador.id);
    expect(issued.comprobante.estado).toBe("emitido");

    expect(received).toHaveLength(1);
    const call = received[0]!;
    expect(call.url).toBe("http://n8n:5678/webhook/facturai-emitido");
    expect(call.headers["X-FacturAI-Event"]).toBe("comprobante.emitido");
    expect(
      verifyOutgoingWebhookSignature(call.body, call.headers["X-FacturAI-Signature"], secret),
    ).toBe(true);

    const parsed = JSON.parse(call.body) as {
      event: string;
      data: { cae: string; pdfPath: string; impTotal: number };
    };
    expect(parsed.event).toBe("comprobante.emitido");
    expect(parsed.data.cae).toBe(issued.comprobante.cae);
    expect(parsed.data.pdfPath).toBe(`/api/comprobantes/${borrador.id}/pdf`);
    expect(parsed.data.impTotal).toBe(50000);

    // Historial de entregas registrado en PostgreSQL
    const deliveries = await listWebhookDeliveries(activeHandle.db, emisorId);
    expect(deliveries).toHaveLength(1);
    expect(deliveries[0]?.ok).toBe(true);
    expect(deliveries[0]?.statusCode).toBe(200);
  });
});
