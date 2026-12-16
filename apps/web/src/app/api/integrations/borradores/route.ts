import {
  ALICUOTA_IVA,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
  normalizeCuit,
} from "@facturai/arca";
import { armarSolicitudCae, InvoicingRuleError } from "@facturai/invoicing";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedContext } from "@/lib/server";

function todayArgentinaYyyymmdd(): string {
  const ar = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${ar.getUTCFullYear()}${pad(ar.getUTCMonth() + 1)}${pad(ar.getUTCDate())}`;
}

function currentMonthRange(): { desde: string; hasta: string } {
  const ar = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const year = ar.getUTCFullYear();
  const month = ar.getUTCMonth();
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, "0");
  return {
    desde: `${year}${pad(month + 1)}01`,
    hasta: `${year}${pad(month + 1)}${pad(lastDay)}`,
  };
}

const CreateDraftApiSchema = z.object({
  receptor: z.object({
    nombre: z.string().min(1),
    docTipo: z.nativeEnum(DOC_TIPO).default(DOC_TIPO.SIN_IDENTIFICAR),
    docNro: z.string().default("0"),
    condicionIvaId: z
      .nativeEnum(CONDICION_IVA_RECEPTOR)
      .default(CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL),
    email: z.string().email().optional(),
  }),
  concepto: z.nativeEnum(CONCEPTO).default(CONCEPTO.SERVICIOS),
  fechaEmision: z.string().regex(/^\d{8}$/).optional(),
  fechaServicioDesde: z.string().regex(/^\d{8}$/).optional(),
  fechaServicioHasta: z.string().regex(/^\d{8}$/).optional(),
  fechaVtoPago: z.string().regex(/^\d{8}$/).optional(),
  moneda: z.string().default(MONEDA.PESOS),
  cotizacion: z.number().positive().default(1),
  preciosIncluyenIva: z.boolean().default(true),
  items: z
    .array(
      z.object({
        descripcion: z.string().min(1),
        cantidad: z.number().positive().default(1),
        precioUnitario: z.number().positive(),
        alicuotaIvaId: z.nativeEnum(ALICUOTA_IVA).default(ALICUOTA_IVA.VEINTIUNO),
      }),
    )
    .min(1),
  /** Si el flujo automatizado quiere emitir directo (ej. ventas confirmadas de tienda/MP) */
  autoConfirm: z.boolean().default(false),
});

/**
 * Endpoint estructurado para flujos de n8n (ej. cobro de Mercado Pago o abonos recurrentes).
 * Valida con `@facturai/invoicing` (RG 5616, letra A/B/C, IVA) y crea un borrador listo para confirmar.
 */
export async function POST(request: Request) {
  try {
    const ctx = await getAuthenticatedContext(request);
    if (!ctx) {
      return NextResponse.json({ error: "No autenticado." }, { status: 401 });
    }

    const body = await request.json();
    const parsed = CreateDraftApiSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0]?.message ?? "Payload inválido.", details: parsed.error.flatten() },
        { status: 400 },
      );
    }

    const input = parsed.data;
    const emisor = await ctx.repo.getEmisor();
    const hoy = input.fechaEmision ?? todayArgentinaYyyymmdd();
    const range = currentMonthRange();
    const esServicio =
      input.concepto === CONCEPTO.SERVICIOS ||
      input.concepto === CONCEPTO.PRODUCTOS_Y_SERVICIOS;

    const fechaServicioDesde = esServicio ? (input.fechaServicioDesde ?? range.desde) : undefined;
    const fechaServicioHasta = esServicio ? (input.fechaServicioHasta ?? range.hasta) : undefined;
    const fechaVtoPago = esServicio ? (input.fechaVtoPago ?? hoy) : undefined;
    const docNroClean =
      input.receptor.docTipo === DOC_TIPO.SIN_IDENTIFICAR
        ? "0"
        : normalizeCuit(input.receptor.docNro) || "0";

    const preparada = armarSolicitudCae(
      {
        emisor: {
          cuit: emisor.cuit,
          condicionIva: emisor.condicionIva,
          ptoVta: emisor.ptoVta,
        },
        receptor: {
          ...input.receptor,
          docNro: docNroClean,
        },
        clase: "factura",
        concepto: input.concepto,
        fechaEmision: hoy,
        fechaServicioDesde,
        fechaServicioHasta,
        fechaVtoPago,
        moneda: input.moneda,
        cotizacion: input.cotizacion,
        preciosIncluyenIva: input.preciosIncluyenIva,
        items: input.items,
      },
      1,
    );

    const borrador = await ctx.repo.crearBorrador({
      estado: "borrador",
      clase: "factura",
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
      receptor: {
        ...input.receptor,
        docNro: docNroClean,
      },
      items: preparada.borrador.items,
      impNeto: preparada.resumen.impNeto,
      impIVA: preparada.resumen.impIVA,
      impTotal: preparada.resumen.impTotal,
    });

    if (input.autoConfirm) {
      const emitted = await ctx.repo.confirmarYEmitir(borrador.id);
      return NextResponse.json(
        {
          comprobante: emitted.comprobante,
          emision: emitted.emision,
          pdfPath: `/api/comprobantes/${emitted.comprobante.id}/pdf`,
        },
        { status: 201 },
      );
    }

    return NextResponse.json(
      {
        comprobante: borrador,
        confirmPath: `/api/comprobantes/${borrador.id}/confirmar`,
      },
      { status: 201 },
    );
  } catch (err) {
    const message = err instanceof Error ? err.message : "Error creando borrador.";
    const status = err instanceof InvoicingRuleError ? 422 : 400;
    return NextResponse.json({ error: message }, { status });
  }
}
