import { runFacturaiAgent, type AgentMessage, type ComprobanteRecord } from "@facturai/agent";
import { formatCuit, type ArcaClient } from "@facturai/arca";
import {
  findEmisorIdByWhatsAppPhone,
  TenantFacturaiRepository,
  type FacturaiDb,
} from "@facturai/db";
import { generarFacturaPdf, labelCondicionIva } from "@facturai/pdf";
import type { WhatsAppInboundEvent, WhatsAppSender } from "./types";

const SESSION_TTL_MS = 15 * 60 * 1000;
const MAX_HISTORY_MESSAGES = 6;
const waSessions = new Map<string, { updatedAt: number; messages: AgentMessage[] }>();

function getConversationHistory(key: string): AgentMessage[] {
  const entry = waSessions.get(key);
  if (!entry) return [];
  if (Date.now() - entry.updatedAt > SESSION_TTL_MS) {
    waSessions.delete(key);
    return [];
  }
  return entry.messages;
}

function saveConversationHistory(key: string, messages: AgentMessage[]): void {
  waSessions.set(key, {
    updatedAt: Date.now(),
    messages: messages.slice(-MAX_HISTORY_MESSAGES),
  });
}

function clearConversationHistory(key: string): void {
  waSessions.delete(key);
}

function pad(n: number, len: number): string {
  return String(n).padStart(len, "0");
}

function formatDateAr(raw?: string): string {
  if (!raw) return "—";
  const d = raw.replace(/[^0-9]/g, "");
  return d.length === 8 ? `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}` : raw;
}

function formatMoney(amount: number, moneda: string): string {
  const prefix = moneda === "DOL" ? "USD " : "$ ";
  return (
    prefix +
    amount.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })
  );
}

function formatDraftPreviewBody(draft: ComprobanteRecord): string {
  const docLabel =
    draft.clase === "nota_credito"
      ? `Nota de Crédito ${draft.letra}`
      : draft.clase === "nota_debito"
        ? `Nota de Débito ${draft.letra}`
        : `Factura ${draft.letra}`;

  const conceptoLabel =
    draft.concepto === 1
      ? "Productos"
      : draft.concepto === 3
        ? "Productos y Servicios"
        : "Servicios";

  const receptorDoc =
    draft.receptor.docTipo === 80 && draft.receptor.docNro.length === 11
      ? `CUIT ${formatCuit(draft.receptor.docNro)}`
      : draft.receptor.docTipo === 96
        ? `DNI ${draft.receptor.docNro}`
        : "Consumidor Final s/identificar";

  const lines = [
    `*${docLabel}* · PV ${pad(draft.ptoVta, 4)} (Cód. ${pad(draft.cbteTipo, 3)})`,
    `• Cliente: *${draft.receptor.nombre}* (${receptorDoc})`,
    `• Cond. IVA (RG 5616): ${labelCondicionIva(draft.receptor.condicionIvaId)}`,
  ];

  if (draft.comprobantesAsociados?.[0]) {
    const asoc = draft.comprobantesAsociados[0];
    lines.push(
      `• Comprobante asociado: ${pad(asoc.ptoVta, 4)}-${pad(asoc.nro, 8)} (Cód. ${pad(asoc.tipo, 3)})`,
    );
  }

  if (draft.receptor.domicilio) {
    lines.push(`• Domicilio: ${draft.receptor.domicilio}`);
  }

  lines.push(`• Condición de venta: ${draft.condicionVenta ?? "Contado"}`);
  lines.push(`• Ítems (${conceptoLabel}):`);
  for (const it of draft.items) {
    const sub =
      Math.round(it.cantidad * it.precioUnitario * (1 - (it.bonificacionPct ?? 0) / 100) * 100) /
      100;
    const um = it.unidadMedida && it.unidadMedida !== "unidades" ? ` ${it.unidadMedida}` : "";
    const bonif = it.bonificacionPct ? ` (-${it.bonificacionPct}%)` : "";
    lines.push(`  - ${it.cantidad}${um} × ${it.descripcion}${bonif}: ${formatMoney(sub, draft.moneda)}`);
  }

  if (draft.tributos && draft.tributos.length > 0) {
    for (const t of draft.tributos) {
      const imp = t.importe ?? Math.round(((t.baseImp * t.alic) / 100) * 100) / 100;
      lines.push(`• ${t.desc} (${t.alic}%): ${formatMoney(imp, draft.moneda)}`);
    }
  }

  if (draft.fechaServicioDesde && draft.fechaServicioHasta) {
    lines.push(
      `• Período: ${formatDateAr(draft.fechaServicioDesde)} al ${formatDateAr(draft.fechaServicioHasta)}` +
        (draft.fechaVtoPago ? ` (Vto. pago: ${formatDateAr(draft.fechaVtoPago)})` : ""),
    );
  }

  lines.push(`• *Total: ${formatMoney(draft.impTotal, draft.moneda)}*`);
  return lines.join("\n");
}

export interface HandleWhatsAppEventOptions {
  event: WhatsAppInboundEvent;
  db: FacturaiDb;
  sender: WhatsAppSender;
  /** Emisor explícito opcional (usado por el simulador web autenticado) */
  emisorIdOverride?: string;
  arcaClient?: ArcaClient | null;
  isProduction?: boolean;
}

function extractDisambiguationCuits(reply: string): string[] {
  const matches = reply.match(/\b\d{2}-\d{8}-\d\b/g) ?? [];
  const unique = [...new Set(matches)];
  return unique.length >= 2 && unique.length <= 3 ? unique : [];
}

/**
 * Procesa un evento entrante de WhatsApp manteniendo la regla central de seguridad:
 * - Mensajes de texto → pasan por `runFacturaiAgent` (que SOLO crea borradores) y devuelven
 *   botones interactivos nativos de WhatsApp (`Confirmar y emitir` / `Descartar`).
 * - Taps en botones (`confirm:<id>` / `cancel:<id>`) → ejecutan directamente contra el repositorio
 *   PostgreSQL y ARCA SIN volver a pasar por el LLM, y envían el PDF oficial con QR.
 * - Taps en botones de desambiguación (`cuit:<11digitos>`) → continúan el turno del agente
 *   recordando monto y concepto previos para armar el borrador.
 */
export async function handleWhatsAppEvent(options: HandleWhatsAppEventOptions): Promise<{
  handled: boolean;
  action: "unlinked_phone" | "agent_reply" | "draft_buttons" | "confirmed_and_emitted" | "cancelled" | "unknown_button";
  comprobanteId?: string;
}> {
  const { event, db, sender, arcaClient, isProduction = false } = options;

  const emisorId =
    options.emisorIdOverride ?? (await findEmisorIdByWhatsAppPhone(db, event.from));

  if (!emisorId) {
    await sender.sendText(
      event.from,
      "Hola 👋 Tu número todavía no está vinculado a ninguna cuenta de *FacturAI*.\n\n" +
        "Ingresá a la web, abrí la pestaña *WhatsApp* y vinculá este número para empezar a facturar por acá.",
    );
    return { handled: true, action: "unlinked_phone" };
  }

  const repo = new TenantFacturaiRepository({ db, emisorId, arcaClient });
  const sessionKey = `${emisorId}:${event.from}`;

  let agentInputText: string | null = event.kind === "text" ? event.text : null;

  // 1. Respuesta a botón interactivo
  if (event.kind === "button_reply") {
    if (event.buttonId.startsWith("cuit:")) {
      const cuitDigits = event.buttonId.slice("cuit:".length).replace(/[^0-9]/g, "");
      agentInputText = `CUIT ${cuitDigits.length === 11 ? formatCuit(cuitDigits) : cuitDigits}`;
    } else {
      clearConversationHistory(sessionKey);
      if (event.buttonId.startsWith("confirm:")) {
        const draftId = event.buttonId.slice("confirm:".length);
        try {
          const [{ comprobante }, emisor] = await Promise.all([
            repo.confirmarYEmitir(draftId),
            repo.getEmisor(),
          ]);

        const pv = pad(comprobante.ptoVta, 4);
        const nro = pad(comprobante.cbteNro ?? 0, 8);
        const titulo =
          comprobante.clase === "nota_credito"
            ? "Nota de Crédito"
            : comprobante.clase === "nota_debito"
              ? "Nota de Débito"
              : "Factura";

        const pdfBuffer = await generarFacturaPdf({
          letra: comprobante.letra,
          cbteTipo: comprobante.cbteTipo,
          tituloDocumento: titulo,
          ptoVta: comprobante.ptoVta,
          cbteNro: comprobante.cbteNro ?? 0,
          fechaEmision: comprobante.fechaEmision,
          fechaServicioDesde: comprobante.fechaServicioDesde,
          fechaServicioHasta: comprobante.fechaServicioHasta,
          fechaVtoPago: comprobante.fechaVtoPago,
          emisor: {
            razonSocial: emisor.razonSocial,
            cuit: emisor.cuit,
            condicionIvaLabel: emisor.condicionIvaLabel,
            domicilio: emisor.domicilio,
            inicioActividades: emisor.inicioActividades,
          },
          receptor: comprobante.receptor,
          condicionVenta: comprobante.condicionVenta,
          items: comprobante.items.map((it) => ({
            descripcion: it.descripcion,
            cantidad: it.cantidad,
            unidadMedida: it.unidadMedida,
            precioUnitario: it.precioUnitario,
            bonificacionPct: it.bonificacionPct,
            subtotal:
              Math.round(
                it.cantidad * it.precioUnitario * (1 - (it.bonificacionPct ?? 0) / 100) * 100,
              ) / 100,
          })),
          impNeto: comprobante.impNeto,
          impTotConc: comprobante.impTotConc,
          impOpEx: comprobante.impOpEx,
          impIVA: comprobante.impIVA,
          impTrib: comprobante.impTrib,
          impTotal: comprobante.impTotal,
          tributos: comprobante.tributos?.map((t) => ({
            desc: t.desc,
            baseImp: t.baseImp,
            alic: t.alic,
            importe: t.importe ?? Math.round(((t.baseImp * t.alic) / 100) * 100) / 100,
          })),
          moneda: comprobante.moneda,
          cotizacion: comprobante.cotizacion,
          cae: comprobante.cae ?? "",
          caeFchVto: comprobante.caeFchVto ?? "",
          qrUrl: comprobante.qrUrl,
          comprobanteAsociado: comprobante.comprobantesAsociados?.[0],
          esHomologacionODemo: !isProduction,
        });

        const filename = `${comprobante.clase}_${comprobante.letra}_${pv}-${nro}.pdf`;
        await sender.sendPdfDocument({
          to: event.from,
          filename,
          caption: `✅ ${titulo} ${comprobante.letra} ${pv}-${nro} · CAE ${comprobante.cae} (vto. ${formatDateAr(comprobante.caeFchVto)})`,
          pdfBuffer,
          comprobanteId: comprobante.id,
        });

        return {
          handled: true,
          action: "confirmed_and_emitted",
          comprobanteId: comprobante.id,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Error desconocido emitiendo en ARCA.";
        await sender.sendText(event.from, `❌ No se pudo emitir el comprobante: ${msg}`);
        return { handled: true, action: "confirmed_and_emitted", comprobanteId: draftId };
      }
    }

    if (event.buttonId.startsWith("cancel:")) {
      const draftId = event.buttonId.slice("cancel:".length);
      try {
        await repo.cancelarBorrador(draftId);
        await sender.sendText(event.from, "Borrador descartado. Cuando quieras armamos otro.");
      } catch (err) {
        const msg = err instanceof Error ? err.message : "No se pudo descartar.";
        await sender.sendText(event.from, msg);
      }
      return { handled: true, action: "cancelled", comprobanteId: draftId };
    }

      await sender.sendText(event.from, "No reconocí esa acción. Escribime qué necesitás facturar.");
      return { handled: true, action: "unknown_button" };
    }
  }

  // 2. Mensaje de texto libre (o tap en botón cuit:<cuit>) → pasa por el agente con contexto reciente (nunca puede emitir)
  const history = getConversationHistory(sessionKey);
  const nextMessages: AgentMessage[] = [...history, { role: "user", content: agentInputText ?? "" }];

  const turn = await runFacturaiAgent({
    store: repo,
    messages: nextMessages,
  });

  if (turn.draftCreated) {
    clearConversationHistory(sessionKey);
    await sender.sendInteractiveButtons({
      to: event.from,
      header: "Vista previa del comprobante",
      body: formatDraftPreviewBody(turn.draftCreated),
      footer: "Tu toque emite en ARCA (la IA no puede emitir)",
      draftId: turn.draftCreated.id,
      buttons: [
        { id: `confirm:${turn.draftCreated.id}`, title: "Confirmar y emitir" },
        { id: `cancel:${turn.draftCreated.id}`, title: "Descartar" },
      ],
    });
    return {
      handled: true,
      action: "draft_buttons",
      comprobanteId: turn.draftCreated.id,
    };
  }

  saveConversationHistory(sessionKey, [
    ...nextMessages,
    { role: "assistant", content: turn.reply },
  ]);

  const formattedReply = turn.reply.replaceAll("**", "*");
  const cuitButtons = extractDisambiguationCuits(turn.reply);
  if (cuitButtons.length >= 2) {
    await sender.sendInteractiveButtons({
      to: event.from,
      header: "Elegí el CUIT del cliente",
      body: formattedReply,
      footer: "Tocá un CUIT o escribí otro distinto",
      buttons: cuitButtons.map((cuit) => ({
        id: `cuit:${cuit.replace(/[^0-9]/g, "")}`,
        title: cuit,
      })),
    });
    return { handled: true, action: "agent_reply" };
  }

  await sender.sendText(event.from, formattedReply);
  return { handled: true, action: "agent_reply" };
}
