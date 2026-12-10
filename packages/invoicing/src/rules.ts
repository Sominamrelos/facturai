import {
  ALICUOTA_IVA,
  CBTE_TIPO,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  isValidCuit,
  normalizeCuit,
  type AlicIvaInput,
  type AlicuotaIvaId,
  type CbteTipo,
  type CondicionIvaReceptorId,
  type SolicitarCaeInput,
} from "@facturai/arca";
import {
  BorradorComprobanteSchema,
  type BorradorComprobante,
  type BorradorComprobanteInput,
  type ClaseDocumento,
  type CondicionIvaEmisor,
} from "./schemas";

export type LetraComprobante = "A" | "B" | "C" | "M";

export class InvoicingRuleError extends Error {
  readonly ruleCode: string;

  constructor(ruleCode: string, message: string) {
    super(message);
    this.name = "InvoicingRuleError";
    this.ruleCode = ruleCode;
  }
}

const PORCENTAJE_IVA: Record<AlicuotaIvaId, number> = {
  [ALICUOTA_IVA.NO_GRAVADO]: 0,
  [ALICUOTA_IVA.EXENTO]: 0,
  [ALICUOTA_IVA.CERO]: 0,
  [ALICUOTA_IVA.DOS_COMA_CINCO]: 2.5,
  [ALICUOTA_IVA.CINCO]: 5,
  [ALICUOTA_IVA.DIEZ_COMA_CINCO]: 10.5,
  [ALICUOTA_IVA.VEINTIUNO]: 21,
  [ALICUOTA_IVA.VEINTISIETE]: 27,
};

const CONDICIONES_PARA_A_O_M = new Set<CondicionIvaReceptorId>([
  CONDICION_IVA_RECEPTOR.IVA_RESPONSABLE_INSCRIPTO,
  CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
  CONDICION_IVA_RECEPTOR.MONOTRIBUTISTA_SOCIAL,
  CONDICION_IVA_RECEPTOR.MONOTRIBUTO_TRABAJADOR_INDEPENDIENTE_PROMOVIDO,
]);

const CONDICIONES_PARA_B = new Set<CondicionIvaReceptorId>([
  CONDICION_IVA_RECEPTOR.IVA_SUJETO_EXENTO,
  CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
  CONDICION_IVA_RECEPTOR.SUJETO_NO_CATEGORIZADO,
  CONDICION_IVA_RECEPTOR.CLIENTE_DEL_EXTERIOR,
  CONDICION_IVA_RECEPTOR.IVA_LIBERADO_LEY_19640,
  CONDICION_IVA_RECEPTOR.IVA_NO_ALCANZADO,
]);

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

/**
 * Determina la letra y el código numérico de comprobante según condición del emisor y receptor.
 * Regla determinística: el LLM nunca elige el código de comprobante.
 */
export function determinarTipoComprobante(
  emisor: CondicionIvaEmisor,
  receptorCondicionIvaId: CondicionIvaReceptorId,
  clase: ClaseDocumento = "factura",
): { letra: LetraComprobante; cbteTipo: CbteTipo } {
  let letra: LetraComprobante;

  if (emisor === "monotributo" || emisor === "exento") {
    letra = "C";
  } else if (emisor === "responsable_inscripto_m") {
    letra = CONDICIONES_PARA_A_O_M.has(receptorCondicionIvaId) ? "M" : "B";
  } else {
    // Responsable Inscripto (Ley 27.618: a Monotributistas también corresponde A)
    letra = CONDICIONES_PARA_A_O_M.has(receptorCondicionIvaId) ? "A" : "B";
  }

  const map: Record<LetraComprobante, Record<ClaseDocumento, CbteTipo>> = {
    A: {
      factura: CBTE_TIPO.FACTURA_A,
      nota_credito: CBTE_TIPO.NOTA_CREDITO_A,
      nota_debito: CBTE_TIPO.NOTA_DEBITO_A,
    },
    B: {
      factura: CBTE_TIPO.FACTURA_B,
      nota_credito: CBTE_TIPO.NOTA_CREDITO_B,
      nota_debito: CBTE_TIPO.NOTA_DEBITO_B,
    },
    C: {
      factura: CBTE_TIPO.FACTURA_C,
      nota_credito: CBTE_TIPO.NOTA_CREDITO_C,
      nota_debito: CBTE_TIPO.NOTA_DEBITO_C,
    },
    M: {
      factura: CBTE_TIPO.FACTURA_M,
      nota_credito: CBTE_TIPO.NOTA_CREDITO_M,
      nota_debito: CBTE_TIPO.NOTA_DEBITO_M,
    },
  };

  return { letra, cbteTipo: map[letra][clase] };
}

/**
 * Valida que `CondicionIVAReceptorId` sea compatible con la letra del comprobante (RG 5616).
 * Previene el rechazo 10243 antes de llamar a ARCA.
 */
export function validarCompatibilidadCondicionIva(
  letra: LetraComprobante,
  condicionIvaId: CondicionIvaReceptorId,
): void {
  if (letra === "C") {
    return;
  }
  if ((letra === "A" || letra === "M") && !CONDICIONES_PARA_A_O_M.has(condicionIvaId)) {
    throw new InvoicingRuleError(
      "RG5616_INCOMPATIBLE_A_M",
      `La condición frente al IVA ${condicionIvaId} no es válida para comprobantes clase ${letra} (RG 5616).`,
    );
  }
  if (letra === "B" && !CONDICIONES_PARA_B.has(condicionIvaId)) {
    throw new InvoicingRuleError(
      "RG5616_INCOMPATIBLE_B",
      `La condición frente al IVA ${condicionIvaId} no es válida para comprobantes clase B (RG 5616).`,
    );
  }
}

export interface ArmarSolicitudOptions {
  /**
   * Monto a partir del cual ARCA exige identificar al Consumidor Final (con DNI o CUIT).
   * Como ARCA actualiza este tope semestralmente, debe configurarse desde la tabla vigente.
   */
  topeIdentificacionConsumidorFinal?: number;
}

export interface SolicitudPreparada {
  letra: LetraComprobante;
  cbteTipo: CbteTipo;
  borrador: BorradorComprobante;
  request: SolicitarCaeInput;
  resumen: {
    impNeto: number;
    impIVA: number;
    impTotal: number;
  };
}

/**
 * Convierte un borrador validado en una solicitud `FECAESolicitar` exacta,
 * aplicando todas las validaciones determinísticas de ARCA antes de emitir.
 */
export function armarSolicitudCae(
  input: BorradorComprobanteInput,
  cbteNro: number,
  options?: ArmarSolicitudOptions,
): SolicitudPreparada {
  if (!Number.isInteger(cbteNro) || cbteNro < 1) {
    throw new InvoicingRuleError("INVALID_CBTE_NRO", "El número de comprobante debe ser entero >= 1");
  }

  const borrador = BorradorComprobanteSchema.parse(input);
  const { letra, cbteTipo } = determinarTipoComprobante(
    borrador.emisor.condicionIva,
    borrador.receptor.condicionIvaId,
    borrador.clase,
  );

  validarCompatibilidadCondicionIva(letra, borrador.receptor.condicionIvaId);

  // 1. Validación de documento del receptor
  const docDigits = normalizeCuit(borrador.receptor.docNro);
  if (letra === "A" || letra === "M") {
    if (borrador.receptor.docTipo !== DOC_TIPO.CUIT || !isValidCuit(docDigits)) {
      throw new InvoicingRuleError(
        "CUIT_REQUERIDO_A_M",
        `Los comprobantes clase ${letra} requieren que el receptor tenga un CUIT válido (DocTipo 80).`,
      );
    }
  } else if (borrador.receptor.docTipo === DOC_TIPO.CUIT && !isValidCuit(docDigits)) {
    throw new InvoicingRuleError("CUIT_RECEPTOR_INVALIDO", "El CUIT del receptor es inválido.");
  }

  // 2. Validación de fechas obligatorias para Servicios (concepto 2) o Productos y Servicios (3)
  const requiereFechasServicio =
    borrador.concepto === CONCEPTO.SERVICIOS ||
    borrador.concepto === CONCEPTO.PRODUCTOS_Y_SERVICIOS;

  if (requiereFechasServicio) {
    if (!borrador.fechaServicioDesde || !borrador.fechaServicioHasta || !borrador.fechaVtoPago) {
      throw new InvoicingRuleError(
        "FECHAS_SERVICIO_REQUERIDAS",
        "Para servicios (concepto 2 o 3) son obligatorias fechaServicioDesde, fechaServicioHasta y fechaVtoPago.",
      );
    }
    if (borrador.fechaServicioDesde > borrador.fechaServicioHasta) {
      throw new InvoicingRuleError(
        "RANGO_SERVICIO_INVALIDO",
        "fechaServicioDesde no puede ser posterior a fechaServicioHasta.",
      );
    }
  }

  // 3. Notas de crédito / débito requieren comprobante asociado
  if (
    (borrador.clase === "nota_credito" || borrador.clase === "nota_debito") &&
    (!borrador.comprobantesAsociados || borrador.comprobantesAsociados.length === 0)
  ) {
    throw new InvoicingRuleError(
      "CBTE_ASOCIADO_REQUERIDO",
      "Las notas de crédito y débito deben informar al menos un comprobante asociado.",
    );
  }

  // 4. Cálculo de importes e IVA
  let impNeto = 0;
  let impIVA = 0;
  let impTotal = 0;
  let ivaArray: AlicIvaInput[] | undefined;

  if (letra === "C") {
    // Factura C (Monotributo / Exento): nunca discrimina IVA ni envía array <Iva>
    const total = round2(
      borrador.items.reduce((acc, item) => acc + item.cantidad * item.precioUnitario, 0),
    );
    impNeto = total;
    impIVA = 0;
    impTotal = total;
  } else {
    // Comprobantes A, B y M: agrupan bases e IVA por alícuota
    const porAlicuota = new Map<AlicuotaIvaId, { base: number; iva: number }>();

    for (const item of borrador.items) {
      const subtotal = item.cantidad * item.precioUnitario;
      const pct = PORCENTAJE_IVA[item.alicuotaIvaId];
      let baseItem: number;
      let ivaItem: number;

      if (borrador.preciosIncluyenIva) {
        baseItem = subtotal / (1 + pct / 100);
        ivaItem = subtotal - baseItem;
      } else {
        baseItem = subtotal;
        ivaItem = subtotal * (pct / 100);
      }

      const prev = porAlicuota.get(item.alicuotaIvaId) ?? { base: 0, iva: 0 };
      prev.base += baseItem;
      prev.iva += ivaItem;
      porAlicuota.set(item.alicuotaIvaId, prev);
    }

    ivaArray = [];
    for (const [id, vals] of porAlicuota.entries()) {
      const baseImp = round2(vals.base);
      const importe = round2(vals.iva);
      ivaArray.push({ id, baseImp, importe });
      impNeto = round2(impNeto + baseImp);
      impIVA = round2(impIVA + importe);
    }
    impTotal = round2(impNeto + impIVA);
  }

  // 5. Tope de identificación de Consumidor Final (configurable)
  const topeCf = options?.topeIdentificacionConsumidorFinal;
  if (
    topeCf !== undefined &&
    borrador.receptor.docTipo === DOC_TIPO.SIN_IDENTIFICAR &&
    impTotal >= topeCf
  ) {
    throw new InvoicingRuleError(
      "IDENTIFICACION_CF_REQUERIDA",
      `El importe ($${impTotal}) alcanza o supera el tope ($${topeCf}): debés identificar al consumidor final con DNI o CUIT.`,
    );
  }

  const request: SolicitarCaeInput = {
    ptoVta: borrador.emisor.ptoVta,
    cbteTipo,
    detalles: [
      {
        concepto: borrador.concepto,
        docTipo: borrador.receptor.docTipo,
        docNro: borrador.receptor.docTipo === DOC_TIPO.SIN_IDENTIFICAR ? 0 : docDigits,
        cbteDesde: cbteNro,
        cbteHasta: cbteNro,
        cbteFch: borrador.fechaEmision,
        impTotal,
        impTotConc: 0,
        impNeto,
        impOpEx: 0,
        impTrib: 0,
        impIVA,
        fchServDesde: requiereFechasServicio ? borrador.fechaServicioDesde : undefined,
        fchServHasta: requiereFechasServicio ? borrador.fechaServicioHasta : undefined,
        fchVtoPago: requiereFechasServicio ? borrador.fechaVtoPago : undefined,
        monId: borrador.moneda,
        monCotiz: borrador.cotizacion,
        condicionIvaReceptorId: borrador.receptor.condicionIvaId,
        cbtesAsoc: borrador.comprobantesAsociados,
        iva: ivaArray,
      },
    ],
  };

  return {
    letra,
    cbteTipo,
    borrador,
    request,
    resumen: { impNeto, impIVA, impTotal },
  };
}
