import {
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
  formatCuit,
  isValidCuit,
} from "@facturai/arca";
import type { FacturaiTools } from "./tools";
import type { AgentMessage, AgentTurnResult, ClienteRecord, ComprobanteRecord, ToolEvent } from "./types";

const MONTHS: Record<string, number> = {
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
};

function parseAmount(text: string): { amount: number; moneda: string } | null {
  const isUsd = /\b(usd|u\$s|d[oó]lares?)\b/i.test(text);

  // Soporta jerga rioplatense: "85 lucas", "120k"
  const lucas = text.match(/\b(\d+(?:[.,]\d+)?)\s*(?:lucas?|k)\b/i);
  if (lucas?.[1]) {
    const num = Number(lucas[1].replace(",", "."));
    if (num > 0) return { amount: Math.round(num * 1000 * 100) / 100, moneda: isUsd ? MONEDA.DOLARES : MONEDA.PESOS };
  }

  // Quita CUITs, números de comprobante, domicilios, porcentajes y punto de venta antes de buscar importes
  const withoutIds = text
    .replace(/\b\d{2}-?\d{8}-?\d\b/g, " ")
    .replace(/\b\d{4}-\d{8}\b/g, " ")
    .replace(/\bdomicilio\s+[^,;\n]+/gi, " ")
    .replace(/\b\d+(?:[.,]\d+)?\s*%/g, " ")
    .replace(/\b(?:pv|punto\s+de\s+venta)\s+\d{1,5}\b/gi, " ");

  const matches = [...withoutIds.matchAll(/(?:\$|ars|usd|u\$s)?\s*(\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?|\d+(?:,\d{1,2})?)/gi)];
  for (const m of matches) {
    const raw = m[1];
    if (!raw) continue;
    // Ignorar años como 2025/2026 si hay otros números, o días cortos de fechas
    const normalized = raw.includes(".") && raw.includes(",")
      ? raw.replaceAll(".", "").replace(",", ".")
      : raw.includes(".") && /\.\d{3}(?:\.|$)/.test(raw)
        ? raw.replaceAll(".", "")
        : raw.replace(",", ".");
    const num = Number(normalized);
    if (num >= 10 && num !== 2025 && num !== 2026 && num !== 2027) {
      return { amount: num, moneda: isUsd ? MONEDA.DOLARES : MONEDA.PESOS };
    }
  }
  return null;
}

function extractMonthRange(text: string): { desde: string; hasta: string; label: string } | undefined {
  const lower = text.toLowerCase();
  const nowAr = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const year = nowAr.getUTCFullYear();
  const pad = (n: number) => String(n).padStart(2, "0");

  for (const [name, monthNum] of Object.entries(MONTHS)) {
    if (new RegExp(`\\b${name}\\b`, "i").test(lower)) {
      const lastDay = new Date(Date.UTC(year, monthNum, 0)).getUTCDate();
      return {
        desde: `${year}${pad(monthNum)}01`,
        hasta: `${year}${pad(monthNum)}${pad(lastDay)}`,
        label: `${name} ${year}`,
      };
    }
  }
  return undefined;
}

function extractCuit(text: string): string | null {
  const m = text.match(/\b(\d{2}-?\d{8}-?\d)\b/);
  if (!m?.[1]) return null;
  const digits = m[1].replace(/[^0-9]/g, "");
  return digits.length === 11 ? digits : null;
}

function extractConcept(text: string): string | null {
  const withoutAmounts = text
    .replace(/\b\d{2}-?\d{8}-?\d\b/g, " ")
    .replace(/\b(?:por\s+)?(?:\$|ars|usd|u\$s)?\s*\d{1,3}(?:\.\d{3})+(?:,\d{1,2})?(?:\s*(?:pesos|ars|usd|d[oó]lares?))?/gi, " ")
    .replace(/\b(?:por\s+)?(?:\$|ars|usd|u\$s)?\s*\d+(?:[.,]\d+)?\s*(?:lucas?|k|pesos|ars|usd|d[oó]lares?)\b/gi, " ")
    .replace(/\s+/g, " ")
    .trim();

  const m = withoutAmounts.match(/\b(?:por|en concepto de|concepto)\s+(.+?)(?:[,;?!]|$)/i);
  if (m?.[1]) {
    const cleaned = m[1]
      .replace(/\b(?:a|para)\s+[A-ZÁÉÍÓÚÑ][^,]+$/u, "")
      .replace(/\b(?:de|por)\s*$/i, "")
      .trim();
    if (cleaned.length >= 2) {
      return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
    }
  }
  return null;
}

function extractClientHint(text: string): string | null {
  if (/consumidor\s+final/i.test(text)) {
    return "Consumidor Final";
  }
  const m = text.match(
    /\b(?:a|para)\s+([A-ZÁÉÍÓÚÑa-záéíóúñ][A-ZÁÉÍÓÚÑa-záéíóúñ.\s]{1,40}?)(?=\s+(?:\$|ars|usd|\d|por\b|en\b|con\b|de\s+\$)|[.,;?!]|$)/u,
  );
  if (m?.[1]) {
    const candidate = m[1].replace(/^(?:la|el|los|las)\s+/i, "").trim();
    if (candidate && !/^(factura|comprobante|nota|mes|servicio)/i.test(candidate)) {
      return candidate;
    }
  }
  return null;
}

function formatMoneyAr(amount: number, moneda: string): string {
  const prefix = moneda === MONEDA.DOLARES ? "USD " : "$";
  return `${prefix}${amount.toLocaleString("es-AR", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/**
 * Agente determinístico en español rioplatense para el modo Demo sin API key de LLM.
 * Ejecuta exactamente las mismas herramientas seguras (`FacturaiTools`) y validaciones de `@facturai/invoicing`.
 */
export async function runLocalDemoAgent(params: {
  messages: AgentMessage[];
  tools: FacturaiTools;
  toolEvents: ToolEvent[];
  getDraftCreated: () => ComprobanteRecord | undefined;
}): Promise<AgentTurnResult> {
  const { messages, tools, toolEvents, getDraftCreated } = params;
  const lastUser = [...messages].reverse().find((m) => m.role === "user")?.content.trim() ?? "";
  const lower = lastUser.toLowerCase();

  // Contexto combinado con el turno anterior si el usuario está completando un dato faltante
  const recentUserText = messages
    .filter((m) => m.role === "user")
    .slice(-2)
    .map((m) => m.content)
    .join(" ");

  const execOpts = { toolCallId: "demo-local", messages: [] as never[], context: {} };

  // 1. Nota de crédito / anulación (incluye seguimiento en 2 turnos si en el turno previo pidió el número)
  const lastAssistant = [...messages].reverse().find((m) => m.role === "assistant")?.content ?? "";
  const isNcFollowUp =
    /qu[eé]\s+n[uú]mero\s+de\s+factura\s+quer[eé]s\s+anular/i.test(lastAssistant) &&
    /^\s*(?:#|nro\.?\s*)?(?:\d{4}-)?0*\d{1,8}\s*$/i.test(lastUser);

  if (/\b(anul[aá]|nota\s+de\s+cr[eé]dito|nc\b)/i.test(lower) || isNcFollowUp) {
    const explicitRef =
      lastUser.match(/(?:factura|comprobante|comp\.?|nro\.?|n°|#)\s*(?:[abcm]\s+)?(?:(\d{4})-)?0*(\d{1,8})\b/i) ??
      lastUser.match(/\b(\d{4})-0*(\d{1,8})\b/) ??
      (isNcFollowUp ? lastUser.match(/^\s*(?:#|nro\.?\s*)?(?:(\d{4})-)?0*(\d{1,8})\s*$/i) : null);

    // Fallback solo si no es una frase con monto parcial sin número de factura explícito
    const fallbackNum =
      !explicitRef && !/\bparcial\b/i.test(lower)
        ? lastUser.match(/(?:(\d{4})-)?0*(\d{1,8})\b/)
        : null;

    const ptoVtaStr = explicitRef?.[1] ?? fallbackNum?.[1];
    const nroStr = explicitRef?.[2] ?? fallbackNum?.[2];

    if (!nroStr) {
      return {
        reply: "¿Qué número de factura querés anular? Por ejemplo: *\"Anulá la factura 124\"*.",
        toolEvents,
        mode: "demo-local",
      };
    }

    const facturaNumero = Number(nroStr);
    const ptoVta = ptoVtaStr ? Number(ptoVtaStr) : undefined;

    // Si pide anulación parcial ("parcial por 20.000"), extraer importeParcial quitando el nro de factura
    let importeParcial: number | undefined;
    if (/\bparcial\b/i.test(lower) || /\bpor\s+\$?\s*\d/i.test(lower)) {
      const withoutInvoiceRef = lastUser.replace(
        /(?:factura|comprobante|comp\.?|nro\.?|n°|#)\s*(?:[abcm]\s+)?(?:\d{4}-)?0*\d{1,8}\b/gi,
        " ",
      );
      const parcialAmt = parseAmount(withoutInvoiceRef);
      if (parcialAmt && parcialAmt.amount > 0) {
        importeParcial = parcialAmt.amount;
      }
    }

    const res = (await tools.prepararNotaCredito.execute(
      {
        facturaNumero,
        ptoVta,
        importeParcial,
        motivo: importeParcial
          ? "Anulación parcial solicitada por el usuario"
          : "Anulación solicitada por el usuario",
      },
      execOpts,
    )) as { ok: boolean; error?: string; comprobanteOriginal?: string; letra?: string; impTotal?: number };

    if (!res.ok) {
      return {
        reply: `${res.error ?? "No pude armar la nota de crédito."} Podés ver tus números emitidos pidiendo *"listar comprobantes"*.`,
        toolEvents,
        mode: "demo-local",
      };
    }

    return {
      reply: `Listo, armé el borrador de **Nota de Crédito ${res.letra}**${importeParcial ? " parcial" : ""} para anular el comprobante **${res.comprobanteOriginal}** por **${formatMoneyAr(res.impTotal ?? 0, MONEDA.PESOS)}**.\n\nRevisá la vista previa y tocá **Confirmar y emitir en ARCA** cuando quieras autorizarla.`,
      draftCreated: getDraftCreated(),
      toolEvents,
      mode: "demo-local",
    };
  }

  // 2. Resumen de facturación / tope monotributo
  if (/\b(cu[aá]nto\s+factur|resumen|tope|categor[ií]a|monotributo|total\s+del\s+mes|trimestre)\b/i.test(lower)) {
    const periodo = /trimestre/i.test(lower)
      ? "trimestre"
      : /a[nñ]o|anual/i.test(lower)
        ? "anio"
        : /anterior|pasado/i.test(lower)
          ? "mes_anterior"
          : "mes_actual";
    const resumen = (await tools.resumenFacturacion.execute({ periodo }, execOpts)) as {
      periodo: string;
      cantidadEmitidos: number;
      totalNetoPeriodo: number;
      acumuladoUltimos12Meses: number;
      categoriaMonotributo?: string;
      topeAnualMonotributo?: number;
      porcentajeTopeMonotributo?: number;
    };

    const lines = [
      `📊 **Resumen (${resumen.periodo.replace("_", " ")})**`,
      `• Comprobantes emitidos: **${resumen.cantidadEmitidos}**`,
      `• Total neto facturado: **${formatMoneyAr(resumen.totalNetoPeriodo, MONEDA.PESOS)}**`,
    ];

    if (resumen.categoriaMonotributo && resumen.topeAnualMonotributo) {
      const pct = resumen.porcentajeTopeMonotributo ?? 0;
      const alerta = pct >= 80 ? " ⚠️ Estás cerca del tope, revisalo con tu contador." : "";
      lines.push(
        `• Monotributo **Cat. ${resumen.categoriaMonotributo}**: llevás **${formatMoneyAr(resumen.acumuladoUltimos12Meses, MONEDA.PESOS)}** acumulados en los últimos 12 meses (**${pct}%** del tope de ${formatMoneyAr(resumen.topeAnualMonotributo, MONEDA.PESOS)}).${alerta}`,
      );
    }

    return { reply: lines.join("\n"), toolEvents, mode: "demo-local" };
  }

  // 3. Listar comprobantes
  if (/\b(list[aá]|mostr[aá]|historial|[uú]ltimas?\s+facturas|mis\s+facturas|comprobantes)\b/i.test(lower)) {
    const res = (await tools.listarComprobantes.execute({ limite: 8 }, execOpts)) as {
      cantidad: number;
      comprobantes: Array<{ tipo: string; numero: string; cliente: string; total: number; estado: string }>;
    };

    if (res.cantidad === 0) {
      return { reply: "Todavía no tenés comprobantes registrados.", toolEvents, mode: "demo-local" };
    }

    const rows = res.comprobantes
      .map(
        (c) =>
          `• **${c.tipo} ${c.numero}** — ${c.cliente} — ${formatMoneyAr(c.total, MONEDA.PESOS)} _(${c.estado})_`,
      )
      .join("\n");

    return {
      reply: `Estos son tus últimos comprobantes:\n\n${rows}`,
      toolEvents,
      mode: "demo-local",
    };
  }

  // 4. Consulta directa de CUIT en padrón (solo si no hay una orden de facturar en curso)
  const cuitInMsg = extractCuit(lastUser);
  if (cuitInMsg && !/\b(factur|haceme|emit|cobr|arm[aá]|prepar[aá])/i.test(recentUserText)) {
    const res = (await tools.consultarCuit.execute({ cuit: cuitInMsg }, execOpts)) as {
      ok: boolean;
      error?: string;
      persona?: {
        cuit: string;
        nombreCompleto: string;
        estadoClave: string;
        esMonotributista: boolean;
        esResponsableInscripto: boolean;
        categoriaMonotributo?: string;
        domicilioFiscal?: { direccion?: string; localidad?: string };
      };
    };

    if (!res.ok || !res.persona) {
      return { reply: res.error ?? "No pude consultar ese CUIT en el padrón.", toolEvents, mode: "demo-local" };
    }

    const p = res.persona;
    const cond = p.esResponsableInscripto
      ? "IVA Responsable Inscripto"
      : p.esMonotributista
        ? `Responsable Monotributo${p.categoriaMonotributo ? ` (${p.categoriaMonotributo})` : ""}`
        : "Consumidor Final / Exento";

    return {
      reply:
        `**${p.nombreCompleto}** (CUIT ${formatCuit(p.cuit)})\n` +
        `• Condición frente al IVA: **${cond}**\n` +
        `• Estado en padrón: ${p.estadoClave}` +
        (p.domicilioFiscal?.direccion ? `\n• Domicilio fiscal: ${p.domicilioFiscal.direccion}` : "") +
        `\n\n¿Querés que prepare una factura para este CUIT?`,
      toolEvents,
      mode: "demo-local",
    };
  }

  // 5. Agenda de clientes
  if (/\b(clientes?|agenda)\b/i.test(lower) && !/\b(factur|haceme|emit)/i.test(lower)) {
    const res = (await tools.buscarCliente.execute({ texto: "" }, execOpts)) as {
      clientes: ClienteRecord[];
    };
    const rows = res.clientes
      .map((c) => `• **${c.nombre}** (${c.docTipo === DOC_TIPO.CUIT ? formatCuit(c.docNro) : "Consumidor Final"})`)
      .join("\n");
    return {
      reply: `Tus clientes guardados en la agenda:\n\n${rows}\n\nPodés decirme por ejemplo: *"Facturale a ${res.clientes[0]?.nombre ?? "Juan"} 85.000 por consultoría"*.`,
      toolEvents,
      mode: "demo-local",
    };
  }

  // 6. Intención de facturación (principal)
  const looksLikeInvoice =
    /\b(factur|haceme|emit|cobr|arm[aá]|prepar[aá])/i.test(recentUserText) ||
    parseAmount(lastUser) !== null;

  if (looksLikeInvoice) {
    const amountInfo = parseAmount(lastUser) ?? parseAmount(recentUserText);
    const cuit = extractCuit(lastUser) ?? extractCuit(recentUserText);
    const clientHint = extractClientHint(lastUser) ?? extractClientHint(recentUserText);
    const concept = extractConcept(lastUser) ?? extractConcept(recentUserText);
    const monthRange = extractMonthRange(lastUser) ?? extractMonthRange(recentUserText);

    // Resolver cliente
    let receptor: {
      clienteId?: string;
      nombre: string;
      docTipo: (typeof DOC_TIPO)[keyof typeof DOC_TIPO];
      docNro: string;
      condicionIvaId: (typeof CONDICION_IVA_RECEPTOR)[keyof typeof CONDICION_IVA_RECEPTOR];
      email?: string;
      domicilio?: string;
    } | null = null;

    if (cuit) {
      const agenda = (await tools.buscarCliente.execute({ texto: cuit }, execOpts)) as {
        clientes: ClienteRecord[];
      };
      if (agenda.clientes[0]) {
        const c = agenda.clientes[0];
        receptor = {
          clienteId: c.id,
          nombre: c.nombre,
          docTipo: c.docTipo,
          docNro: c.docNro,
          condicionIvaId: c.condicionIvaId,
          email: c.email,
          domicilio: c.domicilio,
        };
      } else if (isValidCuit(cuit)) {
        const pad = (await tools.consultarCuit.execute({ cuit }, execOpts)) as {
          ok: boolean;
          error?: string;
          persona?: {
            cuit: string;
            nombreCompleto: string;
            condicionIvaReceptorId: (typeof CONDICION_IVA_RECEPTOR)[keyof typeof CONDICION_IVA_RECEPTOR];
            domicilioFiscal?: { direccion?: string; localidad?: string };
          };
        };
        if (!pad.ok || !pad.persona) {
          return {
            reply: `No pude validar el CUIT ${cuit} en el padrón: ${pad.error ?? "no encontrado"}.`,
            toolEvents,
            mode: "demo-local",
          };
        }
        const domParts = [pad.persona.domicilioFiscal?.direccion, pad.persona.domicilioFiscal?.localidad].filter(Boolean);
        receptor = {
          nombre: pad.persona.nombreCompleto,
          docTipo: DOC_TIPO.CUIT,
          docNro: pad.persona.cuit,
          condicionIvaId: pad.persona.condicionIvaReceptorId,
          domicilio: domParts.length > 0 ? domParts.join(", ") : undefined,
        };
      } else {
        return {
          reply: `El CUIT **${cuit}** tiene el dígito verificador incorrecto. ¿Lo revisás y me lo pasás de nuevo?`,
          toolEvents,
          mode: "demo-local",
        };
      }
    } else if (clientHint) {
      if (/consumidor\s+final/i.test(clientHint)) {
        receptor = {
          nombre: "Consumidor Final",
          docTipo: DOC_TIPO.SIN_IDENTIFICAR,
          docNro: "0",
          condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
        };
      } else {
        const agenda = (await tools.buscarCliente.execute({ texto: clientHint }, execOpts)) as {
          clientes: ClienteRecord[];
        };
        if (agenda.clientes.length > 1) {
          const opciones = agenda.clientes
            .map((c) => `• **${c.nombre}** — CUIT ${c.docTipo === DOC_TIPO.CUIT ? formatCuit(c.docNro) : "Consumidor Final"}`)
            .join("\n");
          return {
            reply: `Hay más de un cliente que coincide con **"${clientHint}"**. Especificame el **CUIT** del destinatario para evitar errores:\n\n${opciones}`,
            toolEvents,
            mode: "demo-local",
          };
        }
        if (agenda.clientes.length === 1) {
          const c = agenda.clientes[0]!;
          receptor = {
            clienteId: c.id,
            nombre: c.nombre,
            docTipo: c.docTipo,
            docNro: c.docNro,
            condicionIvaId: c.condicionIvaId,
            email: c.email,
            domicilio: c.domicilio,
          };
        } else {
          return {
            reply: `No encontré a **"${clientHint}"** en tu agenda. Pasame su **CUIT** (así lo busco en el padrón de ARCA) o decime si va a **Consumidor Final**.`,
            toolEvents,
            mode: "demo-local",
          };
        }
      }
    }

    const parseMultiItems = (
      rawText: string,
      bonifPct: number,
    ): Array<{
      descripcion: string;
      cantidad: number;
      unidadMedida: string;
      precioUnitario: number;
      bonificacionPct: number;
      alicuotaIvaId: 5;
    }> | null => {
      // Detecta patrones tipo "2 x Consultoría $40.000 + 3 horas Soporte $15.000"
      const parts = rawText.split(/\s*\+\s*/);
      if (parts.length < 2) return null;
      const parsed: Array<{
        descripcion: string;
        cantidad: number;
        unidadMedida: string;
        precioUnitario: number;
        bonificacionPct: number;
        alicuotaIvaId: 5;
      }> = [];
      for (const part of parts) {
        const m = part.match(
          /(\d+(?:[.,]\d+)?)\s*(?:x|×|(horas?|unidades?|d[ií]as?|meses?|kg))\s+([^$,;\n]+?)\s+(?:a\s+)?\$?\s*(\d{1,3}(?:\.\d{3})+|\d+(?:[.,]\d+)?)(?:\s*(lucas?|k))?/i,
        );
        if (!m?.[1] || !m[3] || !m[4]) continue;
        const cantidad = Number(m[1].replace(",", "."));
        const unidadMedida = m[2] ? m[2].toLowerCase() : "unidades";
        const descripcion = m[3].trim();
        let precioUnitario = Number(m[4].replaceAll(".", "").replace(",", "."));
        if (m[5]) precioUnitario = Math.round(precioUnitario * 1000);
        if (cantidad > 0 && precioUnitario > 0 && descripcion) {
          parsed.push({
            descripcion,
            cantidad,
            unidadMedida,
            precioUnitario,
            bonificacionPct: bonifPct,
            alicuotaIvaId: 5,
          });
        }
      }
      return parsed.length >= 2 ? parsed : null;
    };

    const bonifMatch =
      recentUserText.match(/\b(?:bonificaci[oó]n|descuento)\s+(?:del?\s+)?(\d+(?:[.,]\d+)?)\s*%/i) ??
      recentUserText.match(/\b(\d+(?:[.,]\d+)?)\s*%\s+(?:de\s+)?(?:bonificaci[oó]n|descuento)\b/i);
    const bonificacionPct = bonifMatch?.[1] ? Number(bonifMatch[1].replace(",", ".")) : 0;

    const multiItems = parseMultiItems(recentUserText, bonificacionPct);

    const faltantes: string[] = [];
    if (!receptor) faltantes.push("el **cliente** (nombre de tu agenda, CUIT o Consumidor Final)");
    if (!multiItems && !amountInfo) faltantes.push("el **monto**");
    if (!multiItems && !concept) faltantes.push("el **concepto** (ej. *consultoría de noviembre*)");

    if (faltantes.length > 0 || !receptor || (!multiItems && (!amountInfo || !concept))) {
      return {
        reply: `Para armar el borrador me falta ${faltantes.join(" y ")}. Decime eso y te muestro la vista previa.`,
        toolEvents,
        mode: "demo-local",
      };
    }

    const esProducto = /\b(venta\s+de|producto|productos|mercader[ií]a|equipo|notebook|insumos?)\b/i.test(
      recentUserText,
    );
    const esServicio = /\b(servicio|servicios|consultor[ií]a|dise[nñ]o|abono|soporte|honorarios)\b/i.test(
      recentUserText,
    );
    const concepto =
      esProducto && esServicio
        ? CONCEPTO.PRODUCTOS_Y_SERVICIOS
        : esProducto
          ? CONCEPTO.PRODUCTOS
          : CONCEPTO.SERVICIOS;

    const clase: "factura" | "nota_debito" = /\bnota\s+de\s+d[eé]bito\b/i.test(recentUserText)
      ? "nota_debito"
      : "factura";
    const letraMatch =
      recentUserText.match(/\b(?:factura|nota\s+de\s+d[eé]bito)\s+tipo\s+([abcm])\b/i) ??
      recentUserText.match(/\b(?:factura|nota\s+de\s+d[eé]bito)\s+([bcm])\b/i) ??
      recentUserText.match(/\b(?:[Ff]actura|[Nn]ota\s+de\s+d[eé]bito)\s+(A)\b(?=\s+(?:a|para|por|al|con|de|sin)\b|[.,;]|$)/);
    const letraSolicitada = letraMatch?.[1]?.toUpperCase() as "A" | "B" | "C" | "M" | undefined;

    const condicionVenta:
      | "Contado"
      | "Transferencia bancaria"
      | "Cuenta Corriente"
      | "Tarjeta de Débito"
      | "Tarjeta de Crédito"
      | "Cheque"
      | "Otra" = /\b(cuenta\s+corriente|cta\.?\s*cte\.?)\b/i.test(recentUserText)
      ? "Cuenta Corriente"
      : /\btransferencia\b/i.test(recentUserText)
        ? "Transferencia bancaria"
        : /\btarjeta\s+de\s+cr[eé]dito\b/i.test(recentUserText)
          ? "Tarjeta de Crédito"
          : /\btarjeta\s+de\s+d[eé]bito\b/i.test(recentUserText)
            ? "Tarjeta de Débito"
            : /\bcheque\b/i.test(recentUserText)
              ? "Cheque"
              : "Contado";

    const domMatch = recentUserText.match(/\bdomicilio\s+([^,;\n]+)/i);
    const receptorDomicilio = domMatch?.[1]?.trim() || receptor.domicilio;

    // Percepciones / otros tributos (ej. "percepción IIBB 3%", "percepción IVA 3%", "impuesto municipal 1,5%")
    const tributos: Array<{ id: number; desc: string; alic: number }> = [];
    const tribRegex =
      /\b(percepci[oó]n\s+(?:de\s+)?(?:iibb|ingresos\s+brutos|iva|municipal|ganancias)|impuesto\s+(?:municipal|interno|provincial)|retenci[oó]n\s+(?:de\s+)?(?:iibb|iva|ganancias))\s+(?:del?\s+)?(\d+(?:[.,]\d+)?)\s*%/gi;
    for (const tm of recentUserText.matchAll(tribRegex)) {
      const label = tm[1]?.trim() ?? "Otros Tributos";
      const alic = Number((tm[2] ?? "0").replace(",", "."));
      if (alic > 0) {
        const lowerLabel = label.toLowerCase();
        const id = lowerLabel.includes("iva")
          ? 6
          : lowerLabel.includes("municipal")
            ? 3
            : lowerLabel.includes("interno")
              ? 4
              : 7;
        tributos.push({
          id,
          desc: label.charAt(0).toUpperCase() + label.slice(1),
          alic,
        });
      }
    }

    const monedaFinal = amountInfo?.moneda ?? MONEDA.PESOS;
    const finalItems = multiItems ?? [
      {
        descripcion: concept ?? "Servicios profesionales",
        cantidad: 1,
        unidadMedida: "unidades",
        precioUnitario: amountInfo!.amount,
        bonificacionPct,
        alicuotaIvaId: 5 as const,
      },
    ];

    const draftRes = (await tools.prepararFactura.execute(
      {
        clase,
        letraSolicitada,
        receptorNombre: receptor.nombre,
        receptorClienteId: receptor.clienteId,
        receptorDocTipo: receptor.docTipo,
        receptorDocNro: receptor.docNro,
        receptorCondicionIvaId: receptor.condicionIvaId,
        receptorEmail: receptor.email,
        receptorDomicilio,
        condicionVenta,
        concepto,
        fechaServicioDesde: monthRange?.desde,
        fechaServicioHasta: monthRange?.hasta,
        moneda: monedaFinal,
        cotizacion: monedaFinal === MONEDA.DOLARES ? 1150 : 1,
        preciosIncluyenIva: true,
        items: finalItems,
        tributos: tributos.length > 0 ? tributos : undefined,
      },
      execOpts,
    )) as {
      ok: boolean;
      error?: string;
      letra?: string;
      impTotal?: number;
      fechaServicioDesde?: string;
      fechaServicioHasta?: string;
    };

    if (!draftRes.ok) {
      return {
        reply: `No pude preparar el borrador por una regla de ARCA:\n\n> ${draftRes.error}\n\nCorregime ese dato y lo vuelvo a armar.`,
        toolEvents,
        mode: "demo-local",
      };
    }

    const periodoNota =
      concepto === CONCEPTO.SERVICIOS && monthRange
        ? ` (período de servicio: ${monthRange.label})`
        : concepto === CONCEPTO.SERVICIOS
          ? " (período de servicio: mes en curso)"
          : "";

    const itemsResumen = finalItems.map((i) => `${i.cantidad}× ${i.descripcion}`).join(" + ");
    return {
      reply:
        `Armé el borrador de **Factura ${draftRes.letra}** para **${receptor.nombre}** por **${formatMoneyAr(draftRes.impTotal ?? amountInfo?.amount ?? 0, monedaFinal)}** (${itemsResumen})${periodoNota}.\n\n` +
        `Revisá la vista previa de abajo y tocá **Confirmar y emitir en ARCA** cuando esté todo bien.`,
      draftCreated: getDraftCreated(),
      toolEvents,
      mode: "demo-local",
    };
  }

  return {
    reply:
      "Decime a quién querés facturarle, cuánto y por qué concepto. Por ejemplo:\n\n" +
      "• *\"Facturale a Juan Pérez 85.000 por consultoría de noviembre\"*\n" +
      "• *\"¿Cuánto facturé este mes y cómo vengo con el monotributo?\"*\n" +
      "• *\"Anulá la factura 124\"*",
    toolEvents,
    mode: "demo-local",
  };
}
