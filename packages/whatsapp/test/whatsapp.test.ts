import crypto from "node:crypto";
import {
  createFacturaiDb,
  normalizeWhatsAppPhone,
  seedDemoAccount,
  TenantFacturaiRepository,
  type DbHandle,
} from "@facturai/db";
import { afterEach, describe, expect, it } from "vitest";
import {
  handleWhatsAppEvent,
  InMemoryWhatsAppSender,
  parseMetaWebhookPayload,
  verifyMetaWebhookChallenge,
  verifyMetaWebhookSignature,
} from "../src/index";

let handle: DbHandle | null = null;

afterEach(async () => {
  if (handle) {
    await handle.close();
    handle = null;
  }
});

describe("@facturai/whatsapp (Meta Cloud API)", () => {
  it("verifica el desafío GET de suscripción del webhook", () => {
    const okParams = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "mi-token-secreto",
      "hub.challenge": "123456789",
    });
    expect(verifyMetaWebhookChallenge(okParams, "mi-token-secreto")).toEqual({
      ok: true,
      challenge: "123456789",
    });

    const badParams = new URLSearchParams({
      "hub.mode": "subscribe",
      "hub.verify_token": "otro",
      "hub.challenge": "123456789",
    });
    expect(verifyMetaWebhookChallenge(badParams, "mi-token-secreto")).toMatchObject({
      ok: false,
      status: 403,
    });
  });

  it("valida firma HMAC-SHA256 X-Hub-Signature-256 y rechaza payloads adulterados", () => {
    const secret = "meta-app-secret-test";
    const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
    const sig = `sha256=${crypto.createHmac("sha256", secret).update(body).digest("hex")}`;

    expect(verifyMetaWebhookSignature(body, sig, secret)).toBe(true);
    expect(verifyMetaWebhookSignature(`${body} `, sig, secret)).toBe(false);
    expect(verifyMetaWebhookSignature(body, "sha256=deadbeef", secret)).toBe(false);
    expect(verifyMetaWebhookSignature(body, null, secret)).toBe(false);
  });

  it("parsea mensajes de texto, taps en botones interactivos e ignora callbacks de status", () => {
    const events = parseMetaWebhookPayload({
      object: "whatsapp_business_account",
      entry: [
        {
          changes: [
            {
              value: {
                contacts: [{ wa_id: "5491155550101", profile: { name: "Lucía" } }],
                messages: [
                  {
                    id: "wamid.1",
                    from: "5491155550101",
                    timestamp: "1733800000",
                    type: "text",
                    text: { body: "Facturale a Juan Pérez 85.000 por consultoría" },
                  },
                  {
                    id: "wamid.2",
                    from: "5491155550101",
                    timestamp: "1733800010",
                    type: "interactive",
                    interactive: {
                      type: "button_reply",
                      button_reply: { id: "confirm:cmp-1", title: "Confirmar y emitir" },
                    },
                  },
                ],
              },
            },
            {
              value: {
                statuses: [{ id: "wamid.old", status: "delivered" }],
              },
            },
          ],
        },
      ],
    });

    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      kind: "text",
      from: "5491155550101",
      profileName: "Lucía",
    });
    expect(events[1]).toMatchObject({
      kind: "button_reply",
      buttonId: "confirm:cmp-1",
    });
  });

  it("normaliza teléfonos argentinos 549 / 54 / 10 dígitos", () => {
    expect(normalizeWhatsAppPhone("+54 9 11 5555-0101")).toBe("5491155550101");
    expect(normalizeWhatsAppPhone("541155550101")).toBe("5491155550101");
    expect(normalizeWhatsAppPhone("11 5555-0101")).toBe("5491155550101");
  });

  it("flujo E2E WhatsApp: texto -> botones interactivos -> tap Confirmar -> emite sin LLM y envía PDF con QR", async () => {
    handle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    const { emisorId } = await seedDemoAccount(handle.db);
    const sender = new InMemoryWhatsAppSender();

    // 1. Número no vinculado recibe instrucciones
    const unlinked = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "text",
        messageId: "m0",
        from: "5491199998888",
        text: "Hola",
        timestamp: "1733800000",
      },
    });
    expect(unlinked.action).toBe("unlinked_phone");
    expect(sender.sent[0]?.kind).toBe("text");

    // 2. Número vinculado pide factura (probamos variante sin 9: 541155550101)
    const draftTurn = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "text",
        messageId: "m1",
        from: "541155550101",
        text: "Facturale a Juan Pérez 85.000 por consultoría de noviembre",
        timestamp: "1733800005",
      },
    });

    expect(draftTurn.action).toBe("draft_buttons");
    expect(draftTurn.comprobanteId).toBeDefined();
    const btnMsg = sender.sent[1];
    expect(btnMsg?.kind).toBe("interactive_buttons");
    if (btnMsg?.kind !== "interactive_buttons") throw new Error("expected buttons");
    expect(btnMsg.buttons.map((b) => b.id)).toEqual([
      `confirm:${draftTurn.comprobanteId}`,
      `cancel:${draftTurn.comprobanteId}`,
    ]);

    // Verificar que todavía es borrador en PostgreSQL (nunca emitido antes del clic)
    const repo = new TenantFacturaiRepository({ db: handle.db, emisorId });
    const before = await repo.obtenerComprobante(draftTurn.comprobanteId!);
    expect(before?.estado).toBe("borrador");

    // 3. Usuario toca el botón "Confirmar y emitir"
    const confirmTurn = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "button_reply",
        messageId: "m2",
        from: "5491155550101",
        buttonId: `confirm:${draftTurn.comprobanteId}`,
        buttonTitle: "Confirmar y emitir",
        timestamp: "1733800020",
      },
    });

    expect(confirmTurn.action).toBe("confirmed_and_emitted");
    const docMsg = sender.sent[2];
    expect(docMsg?.kind).toBe("document");
    if (docMsg?.kind !== "document") throw new Error("expected pdf document");
    expect(docMsg.filename).toMatch(/^factura_C_0003-00000125\.pdf$/);
    expect(docMsg.caption).toContain("CAE");
    expect(docMsg.pdfBytesLength).toBeGreaterThan(3_000);

    const after = await repo.obtenerComprobante(draftTurn.comprobanteId!);
    expect(after?.estado).toBe("emitido");
    expect(after?.cbteNro).toBe(125);
    expect(after?.cae).toMatch(/^\d{14}$/);
  });

  it("desambigua por CUIT en 2 turnos por WhatsApp recordando monto y concepto", async () => {
    handle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    await seedDemoAccount(handle.db);
    const sender = new InMemoryWhatsAppSender();

    // Turno 1: nombre ambiguo ("Juan" coincide con Juan Pérez y Juan Gómez)
    const t1 = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "text",
        messageId: "m-amb-1",
        from: "5491155550101",
        text: "Facturale a Juan 50 lucas por diseño web",
        timestamp: "1733800100",
      },
    });
    expect(t1.action).toBe("agent_reply");
    const askMsg = sender.sent[0];
    expect(askMsg?.kind).toBe("interactive_buttons");
    if (askMsg?.kind === "interactive_buttons") {
      expect(askMsg.body).toContain("CUIT");
      expect(askMsg.buttons.map((b) => b.id)).toEqual([
        "cuit:20345678914",
        "cuit:20289123459",
      ]);
    }

    // Turno 2: el usuario toca el botón del CUIT y el bot recuerda los 50.000 y el concepto
    const t2 = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "button_reply",
        messageId: "m-amb-2",
        from: "5491155550101",
        buttonId: "cuit:20345678914",
        buttonTitle: "20-34567891-4",
        timestamp: "1733800110",
      },
    });
    expect(t2.action).toBe("draft_buttons");
    const btnMsg = sender.sent[1];
    expect(btnMsg?.kind).toBe("interactive_buttons");
    if (btnMsg?.kind === "interactive_buttons") {
      expect(btnMsg.body).toContain("Juan Pérez");
      expect(btnMsg.body).toContain("50.000");
    }
  });

  it("anula factura por WhatsApp emitiendo Nota de Crédito asociada con PDF y bloquea doble anulación", async () => {
    handle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    await seedDemoAccount(handle.db);
    const sender = new InMemoryWhatsAppSender();

    // 1. Pedir anulación de la factura 124
    const t1 = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "text",
        messageId: "m-nc-1",
        from: "5491155550101",
        text: "Anulá la factura 124",
        timestamp: "1733800200",
      },
    });
    expect(t1.action).toBe("draft_buttons");
    expect(t1.comprobanteId).toBeDefined();

    const preview = sender.sent[0];
    expect(preview?.kind).toBe("interactive_buttons");
    if (preview?.kind === "interactive_buttons") {
      expect(preview.body).toContain("Nota de Crédito C");
      expect(preview.body).toContain("0003-00000124");
    }

    // 2. Confirmar con botón → emite Nota de Crédito C en ARCA/sandbox y envía PDF con QR
    const t2 = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "button_reply",
        messageId: "m-nc-2",
        from: "5491155550101",
        buttonId: `confirm:${t1.comprobanteId}`,
        buttonTitle: "Confirmar y emitir",
        timestamp: "1733800210",
      },
    });
    expect(t2.action).toBe("confirmed_and_emitted");

    const pdfMsg = sender.sent[1];
    expect(pdfMsg?.kind).toBe("document");
    if (pdfMsg?.kind === "document") {
      expect(pdfMsg.filename).toMatch(/^nota_credito_C_0003-\d{8}\.pdf$/);
      expect(pdfMsg.caption).toContain("CAE");
      expect(pdfMsg.pdfBytesLength).toBeGreaterThan(3_000);
    }

    // 3. Intentar anular la misma factura 124 por segunda vez → bloqueado
    const t3 = await handleWhatsAppEvent({
      db: handle.db,
      sender,
      event: {
        kind: "text",
        messageId: "m-nc-3",
        from: "5491155550101",
        text: "Anulá la factura 124",
        timestamp: "1733800220",
      },
    });
    expect(t3.action).toBe("agent_reply");
    const dupMsg = sender.sent[2];
    expect(dupMsg?.kind).toBe("text");
    if (dupMsg?.kind === "text") {
      expect(dupMsg.body).toContain("ya fue anulada");
    }
  });
});
