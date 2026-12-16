import { generarFacturaPdf } from "@facturai/pdf";
import { NextResponse } from "next/server";
import { getAuthenticatedContext, getRuntimeInfo } from "@/lib/server";

export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  const ctx = await getAuthenticatedContext(request);
  if (!ctx) {
    return NextResponse.json({ error: "No autenticado." }, { status: 401 });
  }

  const { id } = await context.params;
  const [comprobante, emisor, runtime] = await Promise.all([
    ctx.repo.obtenerComprobante(id),
    ctx.repo.getEmisor(),
    getRuntimeInfo(),
  ]);

  if (!comprobante) {
    return NextResponse.json({ error: "Comprobante no encontrado." }, { status: 404 });
  }
  if (comprobante.estado !== "emitido" || !comprobante.cae || !comprobante.cbteNro) {
    return NextResponse.json(
      { error: "El PDF solo está disponible para comprobantes ya autorizados con CAE." },
      { status: 400 },
    );
  }

  const tituloDocumento =
    comprobante.clase === "nota_credito"
      ? "Nota de Crédito"
      : comprobante.clase === "nota_debito"
        ? "Nota de Débito"
        : "Factura";

  const pdfBuffer = await generarFacturaPdf({
    letra: comprobante.letra,
    cbteTipo: comprobante.cbteTipo,
    tituloDocumento,
    ptoVta: comprobante.ptoVta,
    cbteNro: comprobante.cbteNro,
    fechaEmision: comprobante.fechaEmision,
    fechaServicioDesde: comprobante.fechaServicioDesde,
    fechaServicioHasta: comprobante.fechaServicioHasta,
    fechaVtoPago: comprobante.fechaVtoPago,
    emisor: {
      razonSocial: emisor.razonSocial,
      cuit: emisor.cuit,
      condicionIvaLabel: emisor.condicionIvaLabel,
      domicilio: emisor.domicilio,
      ingresosBrutos: emisor.ingresosBrutos,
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
    cae: comprobante.cae,
    caeFchVto: comprobante.caeFchVto ?? "",
    qrUrl: comprobante.qrUrl,
    comprobanteAsociado: comprobante.comprobantesAsociados?.[0],
    esHomologacionODemo: runtime.arcaMode !== "arca-produccion",
  });

  const pv = String(comprobante.ptoVta).padStart(4, "0");
  const nro = String(comprobante.cbteNro).padStart(8, "0");
  const filename = `${comprobante.clase}_${comprobante.letra}_${pv}-${nro}.pdf`;

  return new NextResponse(new Uint8Array(pdfBuffer), {
    status: 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `inline; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
