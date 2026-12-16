import {
  ALICUOTA_IVA,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
  isValidCuit,
  normalizeCuit,
} from "@facturai/arca";
import { armarSolicitudCae, InvoicingRuleError } from "@facturai/invoicing";
import { tool } from "ai";
import { z } from "zod";
import type { AgentStore, ComprobanteRecord, ToolEvent } from "./types";

function todayArgentinaYyyymmdd(now: Date = new Date()): string {
  const ar = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${ar.getUTCFullYear()}${pad(ar.getUTCMonth() + 1)}${pad(ar.getUTCDate())}`;
}

function defaultMonthRange(now: Date = new Date()): { desde: string; hasta: string } {
  const ar = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const year = ar.getUTCFullYear();
  const month = ar.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    desde: `${year}${pad(month + 1)}01`,
    hasta: `${year}${pad(month + 1)}${pad(lastDay)}`,
  };
}

export interface ToolsCallbacks {
  onToolEvent?: (ev: ToolEvent) => void;
  onDraftCreated?: (draft: ComprobanteRecord) => void;
}

/**
 * Construye el conjunto de herramientas seguras del agente.
 * Por diseño NO existe ninguna tool que emita un comprobante en ARCA:
 * el agente solo consulta datos y crea borradores validados.
 */
export function createFacturaiTools(store: AgentStore, callbacks: ToolsCallbacks = {}) {
  const emitEvent = (toolName: string, summary: string, ok = true) => {
    callbacks.onToolEvent?.({ tool: toolName, summary, ok });
  };

  return {
    buscarCliente: tool({
      description:
        "Busca clientes guardados en la agenda del usuario por nombre, razón social, CUIT o email. Si texto está vacío devuelve todos.",
      inputSchema: z.object({
        texto: z.string().default("").describe("Texto a buscar (nombre, apellido o CUIT)"),
      }),
      execute: async ({ texto }) => {
        const clientes = await store.buscarClientes(texto);
        emitEvent("buscarCliente", `Búsqueda "${texto || "*"}" (${clientes.length} resultados)`);
        return {
          cantidad: clientes.length,
          clientes,
        };
      },
    }),

    consultarCuit: tool({
      description:
        "Consulta un CUIT argentino en el padrón de ARCA (Constancia de Inscripción) para obtener razón social/nombre, condición frente al IVA y domicilio fiscal.",
      inputSchema: z.object({
        cuit: z.string().describe("CUIT de 11 dígitos, con o sin guiones"),
      }),
      execute: async ({ cuit }) => {
        const clean = normalizeCuit(cuit);
        if (!isValidCuit(clean)) {
          emitEvent("consultarCuit", `CUIT inválido: ${cuit}`, false);
          return { ok: false, error: `El CUIT "${cuit}" no es válido (dígito verificador incorrecto).` };
        }
        try {
          const persona = await store.consultarCuitPadron(clean);
          emitEvent("consultarCuit", `Padrón consultado: ${persona.nombreCompleto}`);
          return { ok: true, persona };
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          emitEvent("consultarCuit", `Error consultando CUIT ${clean}`, false);
          return { ok: false, error: msg };
        }
      },
    }),

    guardarCliente: tool({
      description: "Guarda un nuevo cliente en la agenda del usuario para reutilizarlo en futuras facturas.",
      inputSchema: z.object({
        nombre: z.string().min(1),
        docTipo: z.nativeEnum(DOC_TIPO).default(DOC_TIPO.CUIT),
        docNro: z.string().default("0"),
        condicionIvaId: z.nativeEnum(CONDICION_IVA_RECEPTOR).default(CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL),
        email: z.string().email().optional(),
        domicilio: z.string().optional(),
      }),
      execute: async (input) => {
        const cliente = await store.guardarCliente(input);
        emitEvent("guardarCliente", `Cliente guardado: ${cliente.nombre}`);
        return { ok: true, cliente };
      },
    }),

    prepararFactura: tool({
      description:
        "Valida todas las reglas fiscales (tipo A/B/C/M, RG 5616, fechas, IVA) y crea un BORRADOR de factura para que el usuario revise y confirme con botón. NO emite en ARCA.",
      inputSchema: z.object({
        clase: z
          .enum(["factura", "nota_debito"])
          .default("factura")
          .describe("Tipo de comprobante: factura o nota_debito"),
        facturaAsociadaNumero: z
          .number()
          .int()
          .positive()
          .optional()
          .describe("Número de factura asociada (obligatorio cuando clase es nota_debito)"),
        letraSolicitada: z
          .enum(["A", "B", "C", "M"])
          .optional()
          .describe("Letra solicitada por el usuario (se valida contra las reglas obligatorias de ARCA)"),
        receptorNombre: z.string().min(1).describe("Nombre o razón social del cliente"),
        receptorClienteId: z.string().optional().describe("ID del cliente en la agenda, si existe"),
        receptorDocTipo: z
          .nativeEnum(DOC_TIPO)
          .default(DOC_TIPO.SIN_IDENTIFICAR)
          .describe("80=CUIT, 96=DNI, 99=Consumidor Final sin identificar"),
        receptorDocNro: z.string().default("0").describe("Número de documento sin guiones, o 0"),
        receptorCondicionIvaId: z
          .nativeEnum(CONDICION_IVA_RECEPTOR)
          .default(CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL)
          .describe("1=RI, 4=Exento, 5=Consumidor Final, 6=Monotributo, 13=Monotributo Social"),
        receptorEmail: z.string().email().optional(),
        receptorDomicilio: z
          .string()
          .optional()
          .describe("Domicilio fiscal o comercial del receptor"),
        condicionVenta: z
          .enum([
            "Contado",
            "Transferencia bancaria",
            "Cuenta Corriente",
            "Tarjeta de Débito",
            "Tarjeta de Crédito",
            "Cheque",
            "Otra",
          ])
          .default("Contado")
          .describe("Condición de venta del comprobante"),
        concepto: z
          .nativeEnum(CONCEPTO)
          .default(CONCEPTO.SERVICIOS)
          .describe("1=Productos, 2=Servicios, 3=Productos y Servicios"),
        fechaServicioDesde: z.string().regex(/^\d{8}$/).optional().describe("YYYYMMDD"),
        fechaServicioHasta: z.string().regex(/^\d{8}$/).optional().describe("YYYYMMDD"),
        fechaVtoPago: z.string().regex(/^\d{8}$/).optional().describe("YYYYMMDD"),
        moneda: z
          .string()
          .default(MONEDA.PESOS)
          .transform((v) => {
            const up = v.trim().toUpperCase();
            if (up === "ARS" || up === "PESOS" || up === "$") return MONEDA.PESOS;
            if (up === "USD" || up === "U$S" || up === "DOLARES" || up === "DÓLARES") return MONEDA.DOLARES;
            return up;
          })
          .describe("PES (pesos argentinos) o DOL (dólares estadounidenses)"),
        cotizacion: z.number().positive().default(1),
        preciosIncluyenIva: z.boolean().default(true),
        items: z
          .array(
            z.object({
              descripcion: z.string().min(1),
              cantidad: z.number().positive().default(1),
              unidadMedida: z.string().min(1).default("unidades"),
              precioUnitario: z.number().positive(),
              bonificacionPct: z.number().min(0).max(100).default(0),
              alicuotaIvaId: z.nativeEnum(ALICUOTA_IVA).default(ALICUOTA_IVA.VEINTIUNO),
            }),
          )
          .min(1),
        tributos: z
          .array(
            z.object({
              id: z
                .number()
                .int()
                .positive()
                .default(7)
                .describe("1=Nacional, 2=Provincial/IIBB, 3=Municipal, 4=Interno, 6=Percep. IVA, 7=Percep. IIBB, 99=Otros"),
              desc: z.string().min(1).describe("Descripción del tributo/percepción (ej. Percepción IIBB CABA)"),
              baseImp: z
                .number()
                .min(0)
                .optional()
                .describe("Base imponible; si se omite se calcula sobre el subtotal neto de los ítems"),
              alic: z.number().min(0).max(100).describe("Alícuota porcentual (ej. 3 para 3%)"),
              importe: z.number().min(0).optional().describe("Importe explícito; si se omite se calcula baseImp * alic / 100"),
            }),
          )
          .optional()
          .describe("Otros tributos, percepciones o impuestos internos"),
      }),
      execute: async (input) => {
        const emisor = await store.getEmisor();
        const hoy = todayArgentinaYyyymmdd();
        const range = defaultMonthRange();
        const esServicio =
          input.concepto === CONCEPTO.SERVICIOS ||
          input.concepto === CONCEPTO.PRODUCTOS_Y_SERVICIOS;

        const fechaServicioDesde = esServicio ? (input.fechaServicioDesde ?? range.desde) : undefined;
        const fechaServicioHasta = esServicio ? (input.fechaServicioHasta ?? range.hasta) : undefined;
        const fechaVtoPago = esServicio ? (input.fechaVtoPago ?? hoy) : undefined;
        const cleanDocNro =
          input.receptorDocTipo === DOC_TIPO.SIN_IDENTIFICAR
            ? "0"
            : normalizeCuit(input.receptorDocNro) || "0";

        try {
          let comprobantesAsociados:
            | Array<{ tipo: number; ptoVta: number; nro: number; cuit: string; cbteFch: string }>
            | undefined;

          if (input.clase === "nota_debito") {
            if (!input.facturaAsociadaNumero) {
              const msg = "Para emitir una Nota de Débito necesitás indicar el número de factura asociada.";
              emitEvent("prepararFactura", msg, false);
              return { ok: false, error: msg };
            }
            const orig = await store.buscarComprobantePorNumero(input.facturaAsociadaNumero);
            if (!orig || !orig.cbteNro) {
              const msg = `No encontré la factura emitida #${input.facturaAsociadaNumero} para asociar a la Nota de Débito.`;
              emitEvent("prepararFactura", msg, false);
              return { ok: false, error: msg };
            }
            comprobantesAsociados = [
              {
                tipo: orig.cbteTipo,
                ptoVta: orig.ptoVta,
                nro: orig.cbteNro,
                cuit: emisor.cuit,
                cbteFch: orig.fechaEmision,
              },
            ];
          }

          // Subtotal base de ítems para tributos sin baseImp explícita
          const defaultBaseImp =
            Math.round(
              input.items.reduce(
                (acc, it) =>
                  acc +
                  it.cantidad * it.precioUnitario * (1 - (it.bonificacionPct ?? 0) / 100),
                0,
              ) * 100,
            ) / 100;

          const resolvedTributos = input.tributos?.map((t) => {
            const baseImp = t.baseImp ?? defaultBaseImp;
            const importe =
              t.importe !== undefined
                ? Math.round(t.importe * 100) / 100
                : Math.round(((baseImp * t.alic) / 100) * 100) / 100;
            return {
              id: t.id,
              desc: t.desc,
              baseImp,
              alic: t.alic,
              importe,
            };
          });

          // Validación determinística con @facturai/invoicing (nunca delegada al LLM)
          const preparada = armarSolicitudCae(
            {
              emisor: {
                cuit: emisor.cuit,
                condicionIva: emisor.condicionIva,
                ptoVta: emisor.ptoVta,
              },
              receptor: {
                nombre: input.receptorNombre,
                docTipo: input.receptorDocTipo,
                docNro: cleanDocNro,
                condicionIvaId: input.receptorCondicionIvaId,
                email: input.receptorEmail,
              },
              clase: input.clase,
              concepto: input.concepto,
              fechaEmision: hoy,
              fechaServicioDesde,
              fechaServicioHasta,
              fechaVtoPago,
              moneda: input.moneda,
              cotizacion: input.cotizacion,
              preciosIncluyenIva: input.preciosIncluyenIva,
              items: input.items,
              tributos: resolvedTributos,
              comprobantesAsociados,
            },
            1,
          );

          if (input.letraSolicitada && input.letraSolicitada !== preparada.letra) {
            const msg = `Según tu condición frente al IVA (${emisor.condicionIvaLabel}) y la del receptor, ARCA exige emitir letra ${preparada.letra} y no letra ${input.letraSolicitada}.`;
            emitEvent("prepararFactura", `Letra incompatible: ${msg}`, false);
            return { ok: false, error: msg };
          }

          const draft = await store.crearBorrador({
            estado: "borrador",
            clase: input.clase,
            letra: preparada.letra,
            cbteTipo: preparada.cbteTipo,
            ptoVta: emisor.ptoVta,
            concepto: input.concepto,
            fechaEmision: hoy,
            fechaServicioDesde,
            fechaServicioHasta,
            fechaVtoPago,
            moneda: input.moneda,
            cotizacion: input.cotizacion,
            preciosIncluyenIva: input.preciosIncluyenIva,
            condicionVenta: input.condicionVenta,
            receptor: {
              clienteId: input.receptorClienteId,
              nombre: input.receptorNombre,
              docTipo: input.receptorDocTipo,
              docNro: cleanDocNro,
              condicionIvaId: input.receptorCondicionIvaId,
              email: input.receptorEmail,
              domicilio: input.receptorDomicilio,
            },
            items: preparada.borrador.items,
            impNeto: preparada.resumen.impNeto,
            impTotConc: preparada.resumen.impTotConc,
            impOpEx: preparada.resumen.impOpEx,
            impIVA: preparada.resumen.impIVA,
            impTrib: preparada.resumen.impTrib,
            impTotal: preparada.resumen.impTotal,
            tributos: resolvedTributos,
            comprobantesAsociados,
          });

          callbacks.onDraftCreated?.(draft);
          emitEvent(
            "prepararFactura",
            `Borrador ${draft.clase === "nota_debito" ? "Nota de Débito" : "Factura"} ${draft.letra} a ${draft.receptor.nombre} por $${draft.impTotal.toLocaleString("es-AR")}`,
          );

          return {
            ok: true,
            borradorId: draft.id,
            clase: draft.clase,
            letra: draft.letra,
            cbteTipo: draft.cbteTipo,
            ptoVta: draft.ptoVta,
            condicionVenta: draft.condicionVenta,
            receptorDomicilio: draft.receptor.domicilio,
            impNeto: draft.impNeto,
            impTotConc: draft.impTotConc,
            impOpEx: draft.impOpEx,
            impIVA: draft.impIVA,
            impTrib: draft.impTrib,
            impTotal: draft.impTotal,
            fechaServicioDesde: draft.fechaServicioDesde,
            fechaServicioHasta: draft.fechaServicioHasta,
            nota: "Borrador listo. El usuario debe confirmar con el botón en pantalla para emitir en ARCA.",
          };
        } catch (err) {
          const message =
            err instanceof InvoicingRuleError || err instanceof Error
              ? err.message
              : "Error validando los datos del comprobante.";
          emitEvent("prepararFactura", `Validación rechazada: ${message}`, false);
          return { ok: false, error: message };
        }
      },
    }),

    prepararNotaCredito: tool({
      description:
        "Crea un BORRADOR de Nota de Crédito para anular total o parcialmente una factura ya emitida. NO emite en ARCA.",
      inputSchema: z.object({
        facturaNumero: z
          .number()
          .int()
          .positive()
          .describe("Número del comprobante emitido a anular (ej. 124)"),
        ptoVta: z.number().int().positive().optional(),
        importeParcial: z
          .number()
          .positive()
          .optional()
          .describe("Si se indica, arma una Nota de Crédito parcial por ese monto en lugar de anular el 100%"),
        motivo: z.string().default("Anulación de comprobante"),
      }),
      execute: async ({ facturaNumero, ptoVta, importeParcial, motivo }) => {
        const original = await store.buscarComprobantePorNumero(facturaNumero, ptoVta);
        if (!original || original.estado !== "emitido" || !original.cbteNro) {
          emitEvent("prepararNotaCredito", `No se encontró factura emitida #${facturaNumero}`, false);
          return {
            ok: false,
            error: `No encontré una factura emitida con número ${facturaNumero}.`,
          };
        }

        if (original.clase === "nota_credito") {
          emitEvent("prepararNotaCredito", `El comprobante #${facturaNumero} ya es una Nota de Crédito`, false);
          return {
            ok: false,
            error: `El comprobante #${facturaNumero} ya es una Nota de Crédito y no puede anularse con otra Nota de Crédito.`,
          };
        }

        // Evitar doble anulación total sobre el mismo comprobante emitido
        const emitidos = await store.listarComprobantes({ estado: "emitido", limite: 50 });
        const ncPrevias = emitidos.filter(
          (c) =>
            c.clase === "nota_credito" &&
            c.comprobantesAsociados?.some(
              (a) =>
                a.tipo === original.cbteTipo &&
                a.ptoVta === original.ptoVta &&
                a.nro === original.cbteNro,
            ),
        );
        const totalYaAcreditado = ncPrevias.reduce((acc, nc) => acc + nc.impTotal, 0);
        const saldoDisponible = Math.round((original.impTotal - totalYaAcreditado) * 100) / 100;

        if (saldoDisponible <= 0) {
          const ultimaNc = ncPrevias[0]!;
          const ncNro = `${String(ultimaNc.ptoVta).padStart(4, "0")}-${String(ultimaNc.cbteNro ?? 0).padStart(8, "0")}`;
          emitEvent("prepararNotaCredito", `Factura #${facturaNumero} ya anulada por NC ${ncNro}`, false);
          return {
            ok: false,
            error: `La factura ${String(original.ptoVta).padStart(4, "0")}-${String(original.cbteNro).padStart(8, "0")} ya fue anulada totalmente por la Nota de Crédito ${ultimaNc.letra} ${ncNro}.`,
          };
        }

        if (importeParcial !== undefined && importeParcial > saldoDisponible) {
          emitEvent("prepararNotaCredito", `Importe parcial excede saldo ($${saldoDisponible})`, false);
          return {
            ok: false,
            error: `El monto a acreditar ($${importeParcial.toLocaleString("es-AR")}) supera el saldo pendiente de la factura ($${saldoDisponible.toLocaleString("es-AR")}).`,
          };
        }

        const emisor = await store.getEmisor();
        const hoy = todayArgentinaYyyymmdd();
        const cbteAsoc = {
          tipo: original.cbteTipo,
          ptoVta: original.ptoVta,
          nro: original.cbteNro,
          cuit: emisor.cuit,
          cbteFch: original.fechaEmision,
        };

        const esParcial = importeParcial !== undefined && importeParcial < original.impTotal;
        const ncItems = esParcial
          ? [
              {
                descripcion: `Anulación parcial (${motivo}) — comp. ${String(original.ptoVta).padStart(4, "0")}-${String(original.cbteNro).padStart(8, "0")}`,
                cantidad: 1,
                unidadMedida: "unidades",
                precioUnitario: importeParcial,
                bonificacionPct: 0,
                alicuotaIvaId: original.items[0]?.alicuotaIvaId ?? ALICUOTA_IVA.VEINTIUNO,
              },
            ]
          : original.items.map((it) => ({
              ...it,
              descripcion: `Anulación: ${it.descripcion}`,
            }));
        const ncTributos = esParcial ? undefined : original.tributos;

        try {
          const preparada = armarSolicitudCae(
            {
              emisor: {
                cuit: emisor.cuit,
                condicionIva: emisor.condicionIva,
                ptoVta: original.ptoVta,
              },
              receptor: original.receptor,
              clase: "nota_credito",
              concepto: original.concepto,
              fechaEmision: hoy,
              fechaServicioDesde: original.fechaServicioDesde,
              fechaServicioHasta: original.fechaServicioHasta,
              fechaVtoPago: original.fechaVtoPago ? hoy : undefined,
              moneda: original.moneda,
              cotizacion: original.cotizacion,
              preciosIncluyenIva: original.preciosIncluyenIva,
              items: ncItems,
              tributos: ncTributos,
              comprobantesAsociados: [cbteAsoc],
            },
            1,
          );

          const draft = await store.crearBorrador({
            estado: "borrador",
            clase: "nota_credito",
            letra: preparada.letra,
            cbteTipo: preparada.cbteTipo,
            ptoVta: original.ptoVta,
            concepto: original.concepto,
            fechaEmision: hoy,
            fechaServicioDesde: original.fechaServicioDesde,
            fechaServicioHasta: original.fechaServicioHasta,
            fechaVtoPago: original.fechaVtoPago ? hoy : undefined,
            moneda: original.moneda,
            cotizacion: original.cotizacion,
            preciosIncluyenIva: original.preciosIncluyenIva,
            condicionVenta: original.condicionVenta ?? "Contado",
            receptor: original.receptor,
            items: preparada.borrador.items,
            impNeto: preparada.resumen.impNeto,
            impTotConc: preparada.resumen.impTotConc,
            impOpEx: preparada.resumen.impOpEx,
            impIVA: preparada.resumen.impIVA,
            impTrib: preparada.resumen.impTrib,
            impTotal: preparada.resumen.impTotal,
            tributos: ncTributos,
            comprobantesAsociados: [cbteAsoc],
            motivo,
          });

          callbacks.onDraftCreated?.(draft);
          emitEvent(
            "prepararNotaCredito",
            `Borrador NC ${draft.letra} asociada a ${String(original.ptoVta).padStart(4, "0")}-${String(original.cbteNro).padStart(8, "0")}`,
          );

          return {
            ok: true,
            borradorId: draft.id,
            letra: draft.letra,
            comprobanteOriginal: `${String(original.ptoVta).padStart(4, "0")}-${String(original.cbteNro).padStart(8, "0")}`,
            impTotal: draft.impTotal,
            nota: "Borrador de Nota de Crédito listo para que el usuario confirme con el botón.",
          };
        } catch (err) {
          const message =
            err instanceof InvoicingRuleError || err instanceof Error
              ? err.message
              : "Error validando la Nota de Crédito.";
          emitEvent("prepararNotaCredito", `Validación rechazada: ${message}`, false);
          return { ok: false, error: message };
        }
      },
    }),

    listarComprobantes: tool({
      description: "Lista los últimos comprobantes emitidos o borradores del usuario.",
      inputSchema: z.object({
        estado: z.enum(["borrador", "emitido", "cancelado", "rechazado"]).optional(),
        limite: z.number().int().min(1).max(20).default(8),
      }),
      execute: async ({ estado, limite }) => {
        const lista = await store.listarComprobantes({ estado, limite });
        emitEvent("listarComprobantes", `${lista.length} comprobantes encontrados`);
        return {
          cantidad: lista.length,
          comprobantes: lista.map((c) => ({
            id: c.id,
            estado: c.estado,
            tipo: `${c.clase === "nota_credito" ? "Nota de Crédito" : "Factura"} ${c.letra}`,
            numero:
              c.cbteNro !== undefined
                ? `${String(c.ptoVta).padStart(4, "0")}-${String(c.cbteNro).padStart(8, "0")}`
                : "Borrador",
            fecha: c.fechaEmision,
            cliente: c.receptor.nombre,
            total: c.impTotal,
            cae: c.cae,
          })),
        };
      },
    }),

    resumenFacturacion: tool({
      description:
        "Devuelve el resumen de facturación de un período y el porcentaje utilizado del tope anual del monotributo.",
      inputSchema: z.object({
        periodo: z
          .enum(["mes_actual", "mes_anterior", "trimestre", "anio"])
          .default("mes_actual"),
      }),
      execute: async ({ periodo }) => {
        const resumen = await store.resumenFacturacion(periodo);
        emitEvent(
          "resumenFacturacion",
          `Resumen ${periodo}: $${resumen.totalNetoPeriodo.toLocaleString("es-AR")}`,
        );
        return resumen;
      },
    }),
  };
}

export type FacturaiTools = ReturnType<typeof createFacturaiTools>;
