import { CBTE_TIPO, CONDICION_IVA_RECEPTOR, DOC_TIPO, MONEDA } from "@facturai/arca";
import { describe, expect, it } from "vitest";
import { generarFacturaPdf } from "../src/index";

describe("@facturai/pdf", () => {
  it("genera un PDF válido con cabecera %PDF y QR oficial ARCA", async () => {
    const buffer = await generarFacturaPdf({
      letra: "C",
      cbteTipo: CBTE_TIPO.FACTURA_C,
      tituloDocumento: "Factura",
      ptoVta: 3,
      cbteNro: 125,
      fechaEmision: "20261209",
      fechaServicioDesde: "20261101",
      fechaServicioHasta: "20261130",
      fechaVtoPago: "20261209",
      emisor: {
        razonSocial: "Lucía Fernández",
        cuit: "33693450239",
        condicionIvaLabel: "Responsable Monotributo",
        domicilio: "Av. Santa Fe 2450, CABA",
      },
      receptor: {
        nombre: "Juan Pérez",
        docTipo: DOC_TIPO.CUIT,
        docNro: "30500001735",
        condicionIvaId: CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
        domicilio: "Thames 1420, CABA",
      },
      condicionVenta: "Transferencia bancaria",
      items: [
        {
          descripcion: "Consultoría de producto – noviembre 2026",
          cantidad: 1,
          precioUnitario: 85000,
          subtotal: 85000,
        },
      ],
      impNeto: 85000,
      impIVA: 0,
      impTotal: 85000,
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      cae: "76501234567890",
      caeFchVto: "20261219",
      esHomologacionODemo: true,
    });

    expect(buffer.subarray(0, 5).toString("ascii")).toBe("%PDF-");
    expect(buffer.byteLength).toBeGreaterThan(3_000);
  });
});
