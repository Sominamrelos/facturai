"use client";

import type { ComprobanteRecord, EmisorProfile } from "@facturai/agent";
import { CheckCircle2, FileDown, ShieldCheck, X } from "lucide-react";
import QRCode from "qrcode";
import { useEffect, useState } from "react";

const IVA_LABELS: Record<number, string> = {
  1: "IVA Responsable Inscripto",
  4: "IVA Sujeto Exento",
  5: "Consumidor Final",
  6: "Responsable Monotributo",
  7: "Sujeto No Categorizado",
  9: "Cliente del Exterior",
  10: "IVA Liberado",
  13: "Monotributista Social",
  15: "IVA No Alcanzado",
};

function formatDate(raw?: string): string {
  if (!raw) return "—";
  const d = raw.replace(/[^0-9]/g, "");
  if (d.length === 8) return `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}`;
  return raw;
}

function formatMoney(amount: number, moneda: string): string {
  const prefix = moneda === "DOL" ? "USD " : "$ ";
  return (
    prefix +
    amount.toLocaleString("es-AR", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

function formatDoc(docTipo: number, docNro: string): string {
  if (docTipo === 80 && docNro.length === 11) {
    return `CUIT ${docNro.slice(0, 2)}-${docNro.slice(2, 10)}-${docNro.slice(10)}`;
  }
  if (docTipo === 96 && docNro !== "0") {
    return `DNI ${docNro}`;
  }
  return "Consumidor Final s/identificar";
}

function pad(n: number, len: number): string {
  return String(n).padStart(len, "0");
}

interface ComprobanteSheetProps {
  comprobante: ComprobanteRecord;
  emisor: EmisorProfile;
  onConfirm: (id: string) => Promise<void>;
  onCancel: (id: string) => Promise<void>;
  busy?: boolean;
}

export function ComprobanteSheet({
  comprobante,
  emisor,
  onConfirm,
  onCancel,
  busy = false,
}: ComprobanteSheetProps) {
  const [qrSvg, setQrSvg] = useState<string>("");

  useEffect(() => {
    let active = true;
    if (comprobante.qrUrl) {
      QRCode.toString(comprobante.qrUrl, {
        type: "svg",
        margin: 1,
        errorCorrectionLevel: "M",
      })
        .then((svg) => {
          if (active) setQrSvg(svg);
        })
        .catch(() => {});
    } else {
      setQrSvg("");
    }
    return () => {
      active = false;
    };
  }, [comprobante.qrUrl]);

  const docTitle =
    comprobante.clase === "nota_credito"
      ? "Nota de Crédito"
      : comprobante.clase === "nota_debito"
        ? "Nota de Débito"
        : "Factura";

  const numeroFormateado =
    comprobante.cbteNro !== undefined
      ? `${pad(comprobante.ptoVta, 4)}-${pad(comprobante.cbteNro, 8)}`
      : `${pad(comprobante.ptoVta, 4)}-PENDIENTE`;

  const bannerText =
    comprobante.estado === "borrador"
      ? "Borrador pendiente de tu confirmación"
      : comprobante.estado === "emitido"
        ? "Comprobante autorizado con CAE"
        : comprobante.estado === "cancelado"
          ? "Borrador descartado"
          : "Rechazado";

  return (
    <article className="fiscal-sheet" data-state={comprobante.estado}>
      <div className="fiscal-banner">
        <span>{bannerText}</span>
        <span className="mono">
          {comprobante.estado === "emitido" ? `N° ${numeroFormateado}` : `ID ${comprobante.id}`}
        </span>
      </div>

      <div className="fiscal-header">
        <div>
          <div className="fiscal-doc-title">{emisor.razonSocial}</div>
          <div className="fiscal-meta">
            {emisor.condicionIvaLabel}
            <br />
            <span className="mono">
              CUIT {emisor.cuit.slice(0, 2)}-{emisor.cuit.slice(2, 10)}-{emisor.cuit.slice(10)}
            </span>
          </div>
        </div>

        <div className="fiscal-letter-box" aria-label={`Comprobante letra ${comprobante.letra}`}>
          <span className="fiscal-letter">{comprobante.letra}</span>
          <span className="fiscal-code mono">COD. {pad(comprobante.cbteTipo, 3)}</span>
        </div>

        <div className="fiscal-right">
          <div className="fiscal-doc-title">{docTitle}</div>
          <div className="fiscal-meta mono">
            PV {pad(comprobante.ptoVta, 4)} · {comprobante.cbteNro ? pad(comprobante.cbteNro, 8) : "Sin numerar"}
            <br />
            Emisión: {formatDate(comprobante.fechaEmision)}
          </div>
        </div>
      </div>

      <div className="fiscal-receptor">
        <div>
          <span className="fiscal-field-label">Receptor</span>
          <span className="fiscal-field-val">{comprobante.receptor.nombre}</span>
        </div>
        <div>
          <span className="fiscal-field-label">Documento</span>
          <span className="fiscal-field-val mono">
            {formatDoc(comprobante.receptor.docTipo, comprobante.receptor.docNro)}
          </span>
        </div>
        <div>
          <span className="fiscal-field-label">Condición IVA (RG 5616)</span>
          <span className="fiscal-field-val">
            {IVA_LABELS[comprobante.receptor.condicionIvaId] ?? `Cód. ${comprobante.receptor.condicionIvaId}`}
          </span>
        </div>
        <div>
          <span className="fiscal-field-label">Condición de venta</span>
          <span className="fiscal-field-val">{comprobante.condicionVenta ?? "Contado"}</span>
        </div>
        {comprobante.receptor.domicilio && (
          <div>
            <span className="fiscal-field-label">Domicilio</span>
            <span className="fiscal-field-val">{comprobante.receptor.domicilio}</span>
          </div>
        )}
        {comprobante.fechaServicioDesde && comprobante.fechaServicioHasta && (
          <div>
            <span className="fiscal-field-label">Período de servicio</span>
            <span className="fiscal-field-val mono">
              {formatDate(comprobante.fechaServicioDesde)} → {formatDate(comprobante.fechaServicioHasta)}
            </span>
          </div>
        )}
        {comprobante.comprobantesAsociados?.[0] && (
          <div>
            <span className="fiscal-field-label">Comprobante asociado</span>
            <span className="fiscal-field-val mono">
              {pad(comprobante.comprobantesAsociados[0].ptoVta, 4)}-
              {pad(comprobante.comprobantesAsociados[0].nro, 8)}
            </span>
          </div>
        )}
      </div>

      <table className="fiscal-items">
        <thead>
          <tr>
            <th>Concepto</th>
            <th>Cant.</th>
            <th>Subtotal</th>
          </tr>
        </thead>
        <tbody>
          {comprobante.items.map((item, idx) => {
            const sub =
              Math.round(
                item.cantidad * item.precioUnitario * (1 - (item.bonificacionPct ?? 0) / 100) * 100,
              ) / 100;
            const um = item.unidadMedida && item.unidadMedida !== "unidades" ? ` ${item.unidadMedida}` : "";
            return (
              <tr key={`${item.descripcion}-${idx}`}>
                <td>
                  {item.descripcion}
                  {item.bonificacionPct ? ` (bonif. ${item.bonificacionPct}%)` : ""}
                </td>
                <td className="mono">
                  {item.cantidad}
                  {um}
                </td>
                <td className="mono">{formatMoney(sub, comprobante.moneda)}</td>
              </tr>
            );
          })}
          {comprobante.tributos?.map((t, idx) => {
            const imp = t.importe ?? Math.round(((t.baseImp * t.alic) / 100) * 100) / 100;
            return (
              <tr key={`trib-${idx}`}>
                <td>
                  {t.desc} ({t.alic}%)
                </td>
                <td className="mono">Tributo</td>
                <td className="mono">{formatMoney(imp, comprobante.moneda)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>

      <div className="fiscal-total-bar">
        {comprobante.letra !== "C" && (
          <span className="fiscal-total-label mono">
            Neto {formatMoney(comprobante.impNeto, comprobante.moneda)} + IVA{" "}
            {formatMoney(comprobante.impIVA, comprobante.moneda)}
            {(comprobante.impTrib ?? 0) > 0
              ? ` + Trib. ${formatMoney(comprobante.impTrib ?? 0, comprobante.moneda)}`
              : ""}
          </span>
        )}
        {comprobante.letra === "C" && (comprobante.impTrib ?? 0) > 0 && (
          <span className="fiscal-total-label mono">
            Subtotal {formatMoney(comprobante.impNeto, comprobante.moneda)} + Trib.{" "}
            {formatMoney(comprobante.impTrib ?? 0, comprobante.moneda)}
          </span>
        )}
        <span className="fiscal-total-label">Total</span>
        <span className="fiscal-total-amount mono">
          {formatMoney(comprobante.impTotal, comprobante.moneda)}
        </span>
      </div>

      {comprobante.estado === "borrador" && (
        <div className="fiscal-actions">
          <span className="fiscal-guard-note">
            <ShieldCheck size={15} />
            El agente no puede emitir. Confirmá con este botón.
          </span>
          <div className="btn-group">
            <button
              id={`cancel-draft-${comprobante.id}`}
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={() => onCancel(comprobante.id)}
            >
              <X size={14} />
              Descartar
            </button>
            <button
              id={`confirm-draft-${comprobante.id}`}
              type="button"
              className="btn btn-confirm"
              disabled={busy}
              onClick={() => onConfirm(comprobante.id)}
            >
              <CheckCircle2 size={15} />
              {busy ? "Emitiendo en ARCA..." : "Confirmar y emitir en ARCA"}
            </button>
          </div>
        </div>
      )}

      {comprobante.estado === "emitido" && comprobante.cae && (
        <div className="fiscal-authorized-footer">
          <div className="fiscal-cae-block">
            {qrSvg && (
              <div
                className="qr-frame"
                title="Código QR oficial de constatación ARCA"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            )}
            <div className="cae-lines">
              <strong className="mono">CAE {comprobante.cae}</strong>
              <span className="mono">Vto. CAE: {formatDate(comprobante.caeFchVto)}</span>
              <span>QR oficial ARCA (RG 4892)</span>
            </div>
          </div>

          <a
            id={`download-pdf-${comprobante.id}`}
            href={`/api/comprobantes/${comprobante.id}/pdf`}
            target="_blank"
            rel="noreferrer"
            className="btn btn-primary"
          >
            <FileDown size={15} />
            Descargar PDF
          </a>
        </div>
      )}
    </article>
  );
}
