import {
  buildArcaQrUrl,
  CONDICION_IVA_RECEPTOR,
  formatCuit,
  type CbteTipo,
  type CondicionIvaReceptorId,
  type DocTipo,
  type MonedaId,
} from "@facturai/arca";
import type { LetraComprobante } from "@facturai/invoicing";
import PDFDocument from "pdfkit";
import QRCode from "qrcode";

export interface FacturaPdfItem {
  descripcion: string;
  cantidad: number;
  unidadMedida?: string;
  precioUnitario: number;
  bonificacionPct?: number;
  subtotal: number;
}

export interface FacturaPdfTributo {
  desc: string;
  baseImp: number;
  alic: number;
  importe: number;
}

export interface FacturaPdfInput {
  letra: LetraComprobante;
  cbteTipo: CbteTipo | number;
  tituloDocumento: string;
  ptoVta: number;
  cbteNro: number;
  /** YYYYMMDD o YYYY-MM-DD */
  fechaEmision: string;
  fechaServicioDesde?: string;
  fechaServicioHasta?: string;
  fechaVtoPago?: string;
  emisor: {
    razonSocial: string;
    cuit: string;
    condicionIvaLabel: string;
    domicilio?: string;
    ingresosBrutos?: string;
    inicioActividades?: string;
  };
  receptor: {
    nombre: string;
    docTipo: DocTipo;
    docNro: string;
    condicionIvaId: CondicionIvaReceptorId;
    domicilio?: string;
  };
  condicionVenta?: string;
  items: FacturaPdfItem[];
  impNeto: number;
  impTotConc?: number;
  impOpEx?: number;
  impIVA: number;
  impTrib?: number;
  impTotal: number;
  tributos?: FacturaPdfTributo[];
  moneda: MonedaId;
  cotizacion: number;
  cae: string;
  /** YYYYMMDD */
  caeFchVto: string;
  qrUrl?: string;
  comprobanteAsociado?: {
    tipo: number;
    ptoVta: number;
    nro: number;
  };
  /** Agrega marca de agua visible cuando se genera en homologación o modo demo */
  esHomologacionODemo?: boolean;
}

const CONDICION_IVA_LABELS: Record<number, string> = {
  [CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO]: "IVA Responsable Inscripto",
  [CONDICION_IVA_RECEPTOR.IVA_SUJETO_EXENTO]: "IVA Sujeto Exento",
  [CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL]: "Consumidor Final",
  [CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO]: "Responsable Monotributo",
  [CONDICION_IVA_RECEPTOR.SUJETO_NO_CATEGORIZADO]: "Sujeto No Categorizado",
  [CONDICION_IVA_RECEPTOR.PROVEEDOR_DEL_EXTERIOR]: "Proveedor del Exterior",
  [CONDICION_IVA_RECEPTOR.CLIENTE_DEL_EXTERIOR]: "Cliente del Exterior",
  [CONDICION_IVA_RECEPTOR.IVA_LIBERADO_LEY_19640]: "IVA Liberado – Ley Nº 19.640",
  [CONDICION_IVA_RECEPTOR.MONOTRIBUTISTA_SOCIAL]: "Monotributista Social",
  [CONDICION_IVA_RECEPTOR.IVA_NO_ALCANZADO]: "IVA No Alcanzado",
  [CONDICION_IVA_RECEPTOR.MONOTRIBUTO_TRABAJADOR_INDEPENDIENTE_PROMOVIDO]:
    "Monotributo Trabajador Independiente Promovido",
};

export function labelCondicionIva(id: number): string {
  return CONDICION_IVA_LABELS[id] ?? `Condición IVA (${id})`;
}

function formatDateAr(raw: string): string {
  const clean = raw.replace(/[^0-9]/g, "");
  if (clean.length === 8) {
    return `${clean.slice(6, 8)}/${clean.slice(4, 6)}/${clean.slice(0, 4)}`;
  }
  return raw;
}

function formatMoney(amount: number, moneda: string): string {
  const symbol = moneda === "DOL" ? "USD " : "$ ";
  return (
    symbol +
    amount.toLocaleString("es-AR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

function pad(n: number, width: number): string {
  return String(n).padStart(width, "0");
}

/**
 * Genera el PDF A4 de un comprobante ARCA con código QR oficial incrustado.
 */
export async function generarFacturaPdf(input: FacturaPdfInput): Promise<Buffer> {
  const qrUrl =
    input.qrUrl ??
    buildArcaQrUrl({
      fecha: input.fechaEmision,
      cuitEmisor: input.emisor.cuit,
      ptoVta: input.ptoVta,
      tipoCmp: input.cbteTipo,
      nroCmp: input.cbteNro,
      importe: input.impTotal,
      moneda: input.moneda,
      cotizacion: input.cotizacion,
      tipoDocRec: input.receptor.docTipo,
      nroDocRec: input.receptor.docNro,
      cae: input.cae,
    });

  const qrPng = await QRCode.toBuffer(qrUrl, {
    type: "png",
    margin: 1,
    width: 112,
    errorCorrectionLevel: "M",
  });

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 36,
      info: {
        Title: `${input.tituloDocumento} ${input.letra} ${pad(input.ptoVta, 4)}-${pad(input.cbteNro, 8)}`,
        Author: input.emisor.razonSocial,
        Creator: "FacturAI",
      },
    });

    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);

    const left = 36;
    const width = 595.28 - 72; // 523.28
    const right = left + width;
    const mid = left + width / 2;
    const ink = "#14181F";
    const muted = "#52606D";
    const line = "#CBD2D9";

    // Marca de agua en homologación / demo
    if (input.esHomologacionODemo) {
      doc.save();
      doc.translate(297, 420).rotate(-35);
      doc
        .font("Helvetica-Bold")
        .fontSize(26)
        .fillColor("#E12D39")
        .opacity(0.11)
        .text("HOMOLOGACIÓN / SIN VALIDEZ FISCAL", -260, -15, {
          width: 520,
          align: "center",
        });
      doc.restore();
      doc.opacity(1);
    }

    // Etiqueta ORIGINAL
    doc
      .rect(left, 36, width, 20)
      .strokeColor(line)
      .lineWidth(0.8)
      .stroke();
    doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor(ink)
      .text("ORIGINAL", left, 42, { width, align: "center" });

    // Encabezado principal
    const headerTop = 56;
    const headerHeight = 112;
    doc.rect(left, headerTop, width, headerHeight).strokeColor(line).stroke();

    // Línea divisoria vertical central (debajo de la caja de la letra)
    const boxSize = 44;
    doc
      .moveTo(mid, headerTop + boxSize)
      .lineTo(mid, headerTop + headerHeight)
      .strokeColor(line)
      .stroke();

    // Caja de la letra (A / B / C / M)
    doc
      .rect(mid - boxSize / 2, headerTop, boxSize, boxSize)
      .fillAndStroke("#F5F7FA", ink);
    doc
      .font("Helvetica-Bold")
      .fontSize(22)
      .fillColor(ink)
      .text(input.letra, mid - boxSize / 2, headerTop + 6, {
        width: boxSize,
        align: "center",
      });
    doc
      .font("Helvetica")
      .fontSize(7)
      .fillColor(muted)
      .text(`COD. ${pad(input.cbteTipo, 3)}`, mid - boxSize / 2, headerTop + 31, {
        width: boxSize,
        align: "center",
      });

    // Bloque izquierdo: Emisor
    doc
      .font("Helvetica-Bold")
      .fontSize(12)
      .fillColor(ink)
      .text(input.emisor.razonSocial, left + 12, headerTop + 12, {
        width: width / 2 - 42,
      });

    doc.font("Helvetica").fontSize(8.5).fillColor(muted);
    let emisorY = headerTop + 44;
    if (input.emisor.domicilio) {
      doc.text(`Domicilio Comercial: ${input.emisor.domicilio}`, left + 12, emisorY, {
        width: width / 2 - 24,
      });
      emisorY += 16;
    }
    doc
      .font("Helvetica-Bold")
      .fillColor(ink)
      .text(`Condición frente al IVA: `, left + 12, emisorY, { continued: true })
      .font("Helvetica")
      .text(input.emisor.condicionIvaLabel);

    // Bloque derecho: Datos del comprobante
    const rightColX = mid + boxSize / 2 + 12;
    const rightColW = right - rightColX - 10;
    doc
      .font("Helvetica-Bold")
      .fontSize(13)
      .fillColor(ink)
      .text(input.tituloDocumento.toUpperCase(), rightColX, headerTop + 10, {
        width: rightColW,
      });

    doc.fontSize(8.5);
    const metaRows: Array<[string, string]> = [
      ["Punto de Venta:", `${pad(input.ptoVta, 4)}   Comp. Nro: ${pad(input.cbteNro, 8)}`],
      ["Fecha de Emisión:", formatDateAr(input.fechaEmision)],
      ["CUIT:", formatCuit(input.emisor.cuit)],
    ];
    if (input.emisor.ingresosBrutos) {
      metaRows.push(["Ingresos Brutos:", input.emisor.ingresosBrutos]);
    }
    if (input.emisor.inicioActividades) {
      metaRows.push(["Inicio de Actividades:", input.emisor.inicioActividades]);
    }

    let metaY = headerTop + 34;
    for (const [k, v] of metaRows) {
      doc
        .font("Helvetica-Bold")
        .fillColor(ink)
        .text(`${k} `, rightColX, metaY, { continued: true })
        .font("Helvetica")
        .text(v);
      metaY += 13;
    }

    let y = headerTop + headerHeight;

    // Franja de período de servicios (si corresponde)
    if (input.fechaServicioDesde && input.fechaServicioHasta) {
      doc.rect(left, y, width, 24).strokeColor(line).stroke();
      doc
        .font("Helvetica-Bold")
        .fontSize(8.5)
        .fillColor(ink)
        .text("Período Facturado Desde: ", left + 12, y + 8, { continued: true })
        .font("Helvetica")
        .text(`${formatDateAr(input.fechaServicioDesde)}     `, { continued: true })
        .font("Helvetica-Bold")
        .text("Hasta: ", { continued: true })
        .font("Helvetica")
        .text(`${formatDateAr(input.fechaServicioHasta)}     `, { continued: true });

      if (input.fechaVtoPago) {
        doc
          .font("Helvetica-Bold")
          .text("Fecha de Vto. para el pago: ", { continued: true })
          .font("Helvetica")
          .text(formatDateAr(input.fechaVtoPago));
      } else {
        doc.text("");
      }
      y += 24;
    }

    // Datos del receptor
    const hasDomicilio = Boolean(input.receptor.domicilio);
    const extraLines = (hasDomicilio ? 1 : 0) + (input.comprobanteAsociado ? 1 : 0);
    const receptorHeight = 58 + extraLines * 15;
    doc.rect(left, y, width, receptorHeight).strokeColor(line).stroke();
    const docLabel =
      input.receptor.docTipo === 80
        ? `CUIT: ${formatCuit(input.receptor.docNro)}`
        : input.receptor.docTipo === 96
          ? `DNI: ${input.receptor.docNro}`
          : "Sin identificar";

    let recY = y + 10;
    doc
      .font("Helvetica-Bold")
      .fontSize(8.5)
      .fillColor(ink)
      .text("Apellido y Nombre / Razón Social: ", left + 12, recY, { continued: true })
      .font("Helvetica")
      .text(input.receptor.nombre);
    recY += 15;

    doc
      .font("Helvetica-Bold")
      .text("Documento: ", left + 12, recY, { continued: true })
      .font("Helvetica")
      .text(`${docLabel}     `, { continued: true })
      .font("Helvetica-Bold")
      .text("Condición frente al IVA: ", { continued: true })
      .font("Helvetica")
      .text(labelCondicionIva(input.receptor.condicionIvaId));
    recY += 15;

    if (input.receptor.domicilio) {
      doc
        .font("Helvetica-Bold")
        .text("Domicilio: ", left + 12, recY, { continued: true })
        .font("Helvetica")
        .text(input.receptor.domicilio);
      recY += 15;
    }

    doc
      .font("Helvetica-Bold")
      .text("Condición de venta: ", left + 12, recY, { continued: true })
      .font("Helvetica")
      .text(input.condicionVenta || "Contado");
    recY += 15;

    if (input.comprobanteAsociado) {
      doc
        .font("Helvetica-Bold")
        .text("Comprobante asociado: ", left + 12, recY, { continued: true })
        .font("Helvetica")
        .text(
          `COD. ${pad(input.comprobanteAsociado.tipo, 3)}  ${pad(input.comprobanteAsociado.ptoVta, 4)}-${pad(input.comprobanteAsociado.nro, 8)}`,
        );
    }

    y += receptorHeight + 12;

    // Tabla de ítems
    doc.rect(left, y, width, 22).fill("#1F2933");
    doc.font("Helvetica-Bold").fontSize(8.2).fillColor("#FFFFFF");
    doc.text("Producto / Servicio", left + 8, y + 7, { width: 205 });
    doc.text("Cant. / U.M.", left + 215, y + 7, { width: 70, align: "right" });
    doc.text("Precio Unit.", left + 290, y + 7, { width: 78, align: "right" });
    doc.text("Bonif.", left + 372, y + 7, { width: 42, align: "right" });
    doc.text("Subtotal", left + 418, y + 7, { width: 95, align: "right" });
    y += 22;

    doc.font("Helvetica").fontSize(8.2).fillColor(ink);
    for (const item of input.items) {
      const rowHeight = Math.max(
        22,
        doc.heightOfString(item.descripcion, { width: 205 }) + 10,
      );
      doc
        .moveTo(left, y + rowHeight)
        .lineTo(right, y + rowHeight)
        .strokeColor("#E4E7EB")
        .lineWidth(0.5)
        .stroke();

      const umLabel = item.unidadMedida && item.unidadMedida !== "unidades" ? ` ${item.unidadMedida}` : "";
      doc.text(item.descripcion, left + 8, y + 6, { width: 205 });
      doc.text(`${item.cantidad}${umLabel}`, left + 215, y + 6, { width: 70, align: "right" });
      doc.text(formatMoney(item.precioUnitario, input.moneda), left + 290, y + 6, {
        width: 78,
        align: "right",
      });
      doc.text(item.bonificacionPct ? `${item.bonificacionPct}%` : "—", left + 372, y + 6, {
        width: 42,
        align: "right",
      });
      doc.text(formatMoney(item.subtotal, input.moneda), left + 418, y + 6, {
        width: 95,
        align: "right",
      });
      y += rowHeight;
    }

    // Bloque de Otros Tributos / Percepciones (si existen)
    if (input.tributos && input.tributos.length > 0) {
      y += 10;
      doc.font("Helvetica-Bold").fontSize(8.2).fillColor(ink).text("Detalle de Otros Tributos / Percepciones", left + 8, y);
      y += 13;
      doc.font("Helvetica").fontSize(8).fillColor(muted);
      for (const trib of input.tributos) {
        doc
          .text(`${trib.desc} (${trib.alic}% s/ ${formatMoney(trib.baseImp, input.moneda)})`, left + 8, y, {
            width: 380,
          })
          .fillColor(ink)
          .text(formatMoney(trib.importe, input.moneda), left + 418, y, { width: 95, align: "right" })
          .fillColor(muted);
        y += 13;
      }
    }

    // Totales + Pie con QR y CAE (anclado al fondo de la página A4)
    const hasTrib = (input.impTrib ?? 0) > 0;
    const hasNoGravOrEx = (input.impTotConc ?? 0) > 0 || (input.impOpEx ?? 0) > 0;
    const boxH = 66 + (hasTrib ? 16 : 0) + (hasNoGravOrEx ? 16 : 0);
    const totalsTop = Math.max(y + 18, 656 - boxH);
    doc.rect(left, totalsTop, width, boxH).strokeColor(line).lineWidth(0.8).stroke();

    let totY = totalsTop + 10;
    doc.font("Helvetica").fontSize(9);
    if (input.letra !== "C") {
      doc
        .fillColor(muted)
        .text("Importe Neto Gravado:", left + 260, totY, { width: 145, align: "right" })
        .fillColor(ink)
        .text(formatMoney(input.impNeto, input.moneda), left + 410, totY, {
          width: 102,
          align: "right",
        });
      totY += 15;

      if (hasNoGravOrEx) {
        doc
          .fillColor(muted)
          .text("No Gravado / Exento:", left + 260, totY, { width: 145, align: "right" })
          .fillColor(ink)
          .text(
            formatMoney((input.impTotConc ?? 0) + (input.impOpEx ?? 0), input.moneda),
            left + 410,
            totY,
            { width: 102, align: "right" },
          );
        totY += 15;
      }

      doc
        .fillColor(muted)
        .text("IVA:", left + 260, totY, { width: 145, align: "right" })
        .fillColor(ink)
        .text(formatMoney(input.impIVA, input.moneda), left + 410, totY, {
          width: 102,
          align: "right",
        });
      totY += 15;
    } else if (hasTrib) {
      doc
        .fillColor(muted)
        .text("Subtotal:", left + 260, totY, { width: 145, align: "right" })
        .fillColor(ink)
        .text(formatMoney(input.impNeto, input.moneda), left + 410, totY, {
          width: 102,
          align: "right",
        });
      totY += 15;
    }

    if (hasTrib) {
      doc
        .fillColor(muted)
        .text("Importe Otros Tributos:", left + 260, totY, { width: 145, align: "right" })
        .fillColor(ink)
        .text(formatMoney(input.impTrib ?? 0, input.moneda), left + 410, totY, {
          width: 102,
          align: "right",
        });
      totY += 15;
    } else if (input.letra === "C") {
      totY += 18;
    }

    doc
      .font("Helvetica-Bold")
      .fontSize(11)
      .fillColor(ink)
      .text("Importe Total:", left + 260, totY, { width: 145, align: "right" })
      .text(formatMoney(input.impTotal, input.moneda), left + 410, totY, {
        width: 102,
        align: "right",
      });

    // Bloque QR + CAE
    const footerTop = totalsTop + 78;
    doc.image(qrPng, left, footerTop, { width: 96, height: 96 });

    doc
      .font("Helvetica-Bold")
      .fontSize(9)
      .fillColor(ink)
      .text("ARCA — Comprobante Autorizado", left + 108, footerTop + 8, { width: 220 });
    doc
      .font("Helvetica")
      .fontSize(7.5)
      .fillColor(muted)
      .text(
        "Esta Administración Federal no se responsabiliza por los datos ingresados en el detalle de la operación.",
        left + 108,
        footerTop + 22,
        { width: 220 },
      );

    doc
      .font("Helvetica-Bold")
      .fontSize(9.5)
      .fillColor(ink)
      .text("CAE N°:", left + 335, footerTop + 14, { width: 75, align: "right" })
      .font("Helvetica")
      .text(input.cae, left + 415, footerTop + 14, { width: 108, align: "right" });

    doc
      .font("Helvetica-Bold")
      .text("Fecha Vto. CAE:", left + 335, footerTop + 32, { width: 75, align: "right" })
      .font("Helvetica")
      .text(formatDateAr(input.caeFchVto), left + 415, footerTop + 32, {
        width: 108,
        align: "right",
      });

    doc.end();
  });
}
