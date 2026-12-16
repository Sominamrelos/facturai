import {
  ALICUOTA_IVA,
  ArcaTransportError,
  CBTE_TIPO,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  type ArcaClient,
  type ComprobanteConsultado,
} from "@facturai/arca";
import { describe, expect, it, vi } from "vitest";
import {
  armarSolicitudCae,
  determinarTipoComprobante,
  emitirConIdempotencia,
  InMemoryEmissionStateStore,
  InMemoryLockProvider,
  InvoicingRuleError,
  validarCompatibilidadCondicionIva,
  type BorradorComprobanteInput,
} from "../src/index";

const EMISOR_MONO = {
  cuit: "33693450239",
  condicionIva: "monotributo" as const,
  ptoVta: 3,
};

const EMISOR_RI = {
  cuit: "33693450239",
  condicionIva: "responsable_inscripto" as const,
  ptoVta: 2,
};

describe("reglas determinísticas de comprobantes", () => {
  it("determina Factura A, B, C y M + notas de crédito correctamente", () => {
    expect(
      determinarTipoComprobante("monotributo", CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO),
    ).toEqual({ letra: "C", cbteTipo: CBTE_TIPO.FACTURA_C });

    expect(
      determinarTipoComprobante(
        "responsable_inscripto",
        CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
      ),
    ).toEqual({ letra: "A", cbteTipo: CBTE_TIPO.FACTURA_A });

    // Ley 27.618: RI a Monotributista emite Factura A
    expect(
      determinarTipoComprobante(
        "responsable_inscripto",
        CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
      ),
    ).toEqual({ letra: "A", cbteTipo: CBTE_TIPO.FACTURA_A });

    expect(
      determinarTipoComprobante("responsable_inscripto", CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL),
    ).toEqual({ letra: "B", cbteTipo: CBTE_TIPO.FACTURA_B });

    expect(
      determinarTipoComprobante(
        "monotributo",
        CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
        "nota_credito",
      ),
    ).toEqual({ letra: "C", cbteTipo: CBTE_TIPO.NOTA_CREDITO_C });
  });

  it("valida la matriz de compatibilidad RG 5616 antes de llamar a ARCA", () => {
    expect(() =>
      validarCompatibilidadCondicionIva("A", CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL),
    ).toThrow(InvoicingRuleError);

    expect(() =>
      validarCompatibilidadCondicionIva("B", CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO),
    ).toThrow(InvoicingRuleError);

    expect(() =>
      validarCompatibilidadCondicionIva("C", CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL),
    ).not.toThrow();
  });

  it("arma Factura C sin IVA discriminado y exige fechas de servicio para Concepto 2", () => {
    const base: BorradorComprobanteInput = {
      emisor: EMISOR_MONO,
      receptor: {
        nombre: "Juan Pérez",
        docTipo: DOC_TIPO.SIN_IDENTIFICAR,
        docNro: "0",
        condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
      },
      concepto: CONCEPTO.SERVICIOS,
      fechaEmision: "20261209",
      items: [{ descripcion: "Consultoría noviembre", cantidad: 1, precioUnitario: 85000 }],
    };

    // Sin fechas de servicio debe rechazar
    expect(() => armarSolicitudCae(base, 125)).toThrow(/FECHAS_SERVICIO|obligatorias/i);

    const ok = armarSolicitudCae(
      {
        ...base,
        fechaServicioDesde: "20261101",
        fechaServicioHasta: "20261130",
        fechaVtoPago: "20261209",
      },
      125,
    );

    expect(ok.letra).toBe("C");
    expect(ok.cbteTipo).toBe(CBTE_TIPO.FACTURA_C);
    expect(ok.resumen).toEqual({
      impNeto: 85000,
      impTotConc: 0,
      impOpEx: 0,
      impIVA: 0,
      impTrib: 0,
      impTotal: 85000,
    });
    expect(ok.request.detalles[0]?.iva).toBeUndefined();
    expect(ok.request.detalles[0]?.condicionIvaReceptorId).toBe(
      CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
    );
  });

  it("calcula IVA por alícuota para Factura A (neto + IVA) y Factura B (final con IVA incluido)", () => {
    const facA = armarSolicitudCae(
      {
        emisor: EMISOR_RI,
        receptor: {
          nombre: "Acme S.A.",
          docTipo: DOC_TIPO.CUIT,
          docNro: "30-50000173-5",
          condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
        },
        concepto: CONCEPTO.PRODUCTOS,
        fechaEmision: "20261209",
        preciosIncluyenIva: false,
        items: [
          {
            descripcion: "Licencia software",
            cantidad: 1,
            precioUnitario: 1000,
            alicuotaIvaId: ALICUOTA_IVA.VEINTIUNO,
          },
          {
            descripcion: "Hardware gravado 10.5%",
            cantidad: 2,
            precioUnitario: 500,
            alicuotaIvaId: ALICUOTA_IVA.DIEZ_COMA_CINCO,
          },
        ],
      },
      42,
    );

    expect(facA.letra).toBe("A");
    expect(facA.resumen).toEqual({
      impNeto: 2000,
      impTotConc: 0,
      impOpEx: 0,
      impIVA: 315,
      impTrib: 0,
      impTotal: 2315,
    });
    expect(facA.request.detalles[0]?.iva).toEqual([
      { id: ALICUOTA_IVA.VEINTIUNO, baseImp: 1000, importe: 210 },
      { id: ALICUOTA_IVA.DIEZ_COMA_CINCO, baseImp: 1000, importe: 105 },
    ]);

    const facB = armarSolicitudCae(
      {
        emisor: EMISOR_RI,
        receptor: {
          nombre: "Consumidor Final",
          docTipo: DOC_TIPO.SIN_IDENTIFICAR,
          docNro: "0",
          condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
        },
        concepto: CONCEPTO.PRODUCTOS,
        fechaEmision: "20261209",
        preciosIncluyenIva: true,
        items: [{ descripcion: "Producto", cantidad: 1, precioUnitario: 1210 }],
      },
      10,
    );

    expect(facB.letra).toBe("B");
    expect(facB.resumen).toEqual({
      impNeto: 1000,
      impTotConc: 0,
      impOpEx: 0,
      impIVA: 210,
      impTrib: 0,
      impTotal: 1210,
    });
  });

  it("calcula múltiples ítems con bonificación, exento y otros tributos (percepción IIBB) en Factura A", () => {
    const facA = armarSolicitudCae(
      {
        emisor: EMISOR_RI,
        receptor: {
          nombre: "Empresa Cliente S.A.",
          docTipo: DOC_TIPO.CUIT,
          docNro: "30-50000173-5",
          condicionIvaId: CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
        },
        concepto: CONCEPTO.PRODUCTOS,
        fechaEmision: "20261209",
        preciosIncluyenIva: false,
        items: [
          {
            descripcion: "Licencia anual",
            cantidad: 2,
            unidadMedida: "unidades",
            precioUnitario: 1000,
            bonificacionPct: 10, // 2000 - 10% = 1800 neto + 378 IVA (21%)
            alicuotaIvaId: ALICUOTA_IVA.VEINTIUNO,
          },
          {
            descripcion: "Libro técnico exento",
            cantidad: 1,
            precioUnitario: 500,
            alicuotaIvaId: ALICUOTA_IVA.EXENTO,
          },
        ],
        tributos: [
          {
            id: 7,
            desc: "Percepción IIBB CABA",
            baseImp: 1800,
            alic: 3, // 54
          },
        ],
      },
      15,
    );

    expect(facA.letra).toBe("A");
    expect(facA.resumen).toEqual({
      impNeto: 1800,
      impTotConc: 0,
      impOpEx: 500,
      impIVA: 378,
      impTrib: 54,
      impTotal: 2732,
    });
    expect(facA.request.detalles[0]?.tributos).toEqual([
      { id: 7, desc: "Percepción IIBB CABA", baseImp: 1800, alic: 3, importe: 54 },
    ]);
  });

  it("exige comprobante asociado para notas de crédito y respeta tope de consumidor final", () => {
    expect(() =>
      armarSolicitudCae(
        {
          emisor: EMISOR_MONO,
          receptor: {
            nombre: "Juan",
            docTipo: DOC_TIPO.SIN_IDENTIFICAR,
            docNro: "0",
            condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
          },
          clase: "nota_credito",
          concepto: CONCEPTO.PRODUCTOS,
          fechaEmision: "20261209",
          items: [{ descripcion: "Anulación", cantidad: 1, precioUnitario: 1000 }],
        },
        1,
      ),
    ).toThrow(/comprobante asociado/i);

    expect(() =>
      armarSolicitudCae(
        {
          emisor: EMISOR_MONO,
          receptor: {
            nombre: "Consumidor Final",
            docTipo: DOC_TIPO.SIN_IDENTIFICAR,
            docNro: "0",
            condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
          },
          concepto: CONCEPTO.PRODUCTOS,
          fechaEmision: "20261209",
          items: [{ descripcion: "Venta grande", cantidad: 1, precioUnitario: 500000 }],
        },
        1,
        { topeIdentificacionConsumidorFinal: 400000 },
      ),
    ).toThrow(/identificar al consumidor final/i);
  });
});

describe("emisión idempotente con lock", () => {
  const borradorValido: BorradorComprobanteInput = {
    emisor: EMISOR_MONO,
    receptor: {
      nombre: "Juan Pérez",
      docTipo: DOC_TIPO.SIN_IDENTIFICAR,
      docNro: "0",
      condicionIvaId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
    },
    concepto: CONCEPTO.PRODUCTOS,
    fechaEmision: "20261209",
    items: [{ descripcion: "Servicio", cantidad: 1, precioUnitario: 85000 }],
  };

  it("recupera el CAE vía FECompConsultar en un reintento tras timeout sin duplicar la factura", async () => {
    const issuedInArca = new Map<number, ComprobanteConsultado>();
    let lastNro = 124;

    const arcaMock: Pick<
      ArcaClient,
      "cuit" | "ultimoAutorizado" | "solicitarCae" | "consultarComprobante"
    > = {
      cuit: EMISOR_MONO.cuit,
      ultimoAutorizado: vi.fn(async () => lastNro),
      consultarComprobante: vi.fn(async (_pv, _tipo, nro) => issuedInArca.get(nro) ?? null),
      solicitarCae: vi.fn(async (req) => {
        const det = req.detalles[0]!;
        // Simula el peor caso real: ARCA SÍ autorizó el comprobante #125,
        // pero la respuesta se perdió por timeout de red.
        lastNro = det.cbteDesde;
        issuedInArca.set(det.cbteDesde, {
          ptoVta: req.ptoVta,
          cbteTipo: req.cbteTipo,
          cbteDesde: det.cbteDesde,
          cbteHasta: det.cbteHasta,
          cbteFch: det.cbteFch,
          concepto: det.concepto,
          docTipo: det.docTipo,
          docNro: String(det.docNro),
          impTotal: det.impTotal,
          impNeto: det.impNeto,
          impIVA: det.impIVA,
          monId: det.monId,
          monCotiz: det.monCotiz,
          resultado: "A",
          codAutorizacion: "76501234567890",
          emisionTipo: "CAE",
          fchVto: "20261219",
          fchProceso: "20261209180000",
          observaciones: [],
        });
        throw new ArcaTransportError("Timeout recibiendo respuesta de ARCA");
      }),
    };

    const lockProvider = new InMemoryLockProvider();
    const stateStore = new InMemoryEmissionStateStore();

    // Intento 1: falla por timeout luego de que ARCA emitió #125
    await expect(
      emitirConIdempotencia({
        arca: arcaMock,
        borrador: borradorValido,
        idempotencyKey: "draft-001",
        lockProvider,
        stateStore,
      }),
    ).rejects.toBeInstanceOf(ArcaTransportError);

    // Intento 2 (reintento del worker): consulta #125 en ARCA y lo recupera sin volver a llamar a FECAESolicitar
    const recovered = await emitirConIdempotencia({
      arca: arcaMock,
      borrador: borradorValido,
      idempotencyKey: "draft-001",
      lockProvider,
      stateStore,
    });

    expect(recovered.recuperadoDeArca).toBe(true);
    expect(recovered.cbteNro).toBe(125);
    expect(recovered.cae).toBe("76501234567890");
    expect(recovered.qrUrl).toContain("https://www.afip.gob.ar/fe/qr/?p=");
    expect(arcaMock.solicitarCae).toHaveBeenCalledTimes(1);
    expect(arcaMock.consultarComprobante).toHaveBeenCalledWith(3, CBTE_TIPO.FACTURA_C, 125);
  });

  it("serializa emisiones concurrentes para el mismo punto de venta y asigna números correlativos", async () => {
    let lastNro = 0;

    const arcaMock: Pick<
      ArcaClient,
      "cuit" | "ultimoAutorizado" | "solicitarCae" | "consultarComprobante"
    > = {
      cuit: EMISOR_MONO.cuit,
      ultimoAutorizado: vi.fn(async () => {
        await new Promise((r) => setTimeout(r, 10));
        return lastNro;
      }),
      consultarComprobante: vi.fn(async () => null),
      solicitarCae: vi.fn(async (req) => {
        const det = req.detalles[0]!;
        await new Promise((r) => setTimeout(r, 15));
        expect(det.cbteDesde).toBe(lastNro + 1);
        lastNro = det.cbteDesde;
        return {
          cuit: EMISOR_MONO.cuit,
          ptoVta: req.ptoVta,
          cbteTipo: req.cbteTipo,
          fchProceso: "20261209180000",
          resultado: "A",
          reproceso: "N",
          detalles: [
            {
              concepto: det.concepto,
              docTipo: det.docTipo,
              docNro: String(det.docNro),
              cbteDesde: det.cbteDesde,
              cbteHasta: det.cbteHasta,
              cbteFch: det.cbteFch,
              resultado: "A",
              cae: `7650000000000${det.cbteDesde}`,
              caeFchVto: "20261219",
              observaciones: [],
            },
          ],
          observaciones: [],
          errores: [],
          eventos: [],
        };
      }),
    };

    const lockProvider = new InMemoryLockProvider();
    const stateStore = new InMemoryEmissionStateStore();

    const results = await Promise.all([
      emitirConIdempotencia({
        arca: arcaMock,
        borrador: borradorValido,
        idempotencyKey: "draft-a",
        lockProvider,
        stateStore,
      }),
      emitirConIdempotencia({
        arca: arcaMock,
        borrador: borradorValido,
        idempotencyKey: "draft-b",
        lockProvider,
        stateStore,
      }),
      emitirConIdempotencia({
        arca: arcaMock,
        borrador: borradorValido,
        idempotencyKey: "draft-c",
        lockProvider,
        stateStore,
      }),
    ]);

    expect(results.map((r) => r.cbteNro)).toEqual([1, 2, 3]);
  });
});
