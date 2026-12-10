import {
  buildArcaQrUrl,
  type ArcaClient,
  type CbteTipo,
  type ComprobanteConsultado,
} from "@facturai/arca";
import {
  armarSolicitudCae,
  determinarTipoComprobante,
  type ArmarSolicitudOptions,
  type LetraComprobante,
} from "./rules";
import type { BorradorComprobanteInput } from "./schemas";

/**
 * Interfaz de lock distribuido por (cuit, ptoVta, cbteTipo) para evitar colisiones
 * de numeración correlativa en ARCA. En producción se implementa sobre Redis.
 */
export interface LockProvider {
  withLock<T>(key: string, fn: () => Promise<T>): Promise<T>;
}

/**
 * Lock en memoria por clave para entornos de proceso único y tests.
 */
export class InMemoryLockProvider implements LockProvider {
  private readonly queues = new Map<string, Promise<void>>();

  async withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const prev = this.queues.get(key) ?? Promise.resolve();
    let release!: () => void;
    const next = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = prev.then(() => next);
    this.queues.set(key, tail);

    await prev;
    try {
      return await fn();
    } finally {
      release();
      if (this.queues.get(key) === tail) {
        this.queues.delete(key);
      }
    }
  }
}

export interface EmissionRecord {
  /** Número correlativo ya reservado para este borrador en un intento previo */
  cbteNroAsignado?: number;
}

export interface EmissionStateStore {
  get(idempotencyKey: string): Promise<EmissionRecord | null>;
  save(idempotencyKey: string, record: EmissionRecord): Promise<void>;
}

export class InMemoryEmissionStateStore implements EmissionStateStore {
  private readonly map = new Map<string, EmissionRecord>();

  async get(idempotencyKey: string): Promise<EmissionRecord | null> {
    return this.map.get(idempotencyKey) ?? null;
  }

  async save(idempotencyKey: string, record: EmissionRecord): Promise<void> {
    this.map.set(idempotencyKey, record);
  }
}

export interface EmisionResultado {
  letra: LetraComprobante;
  cbteTipo: CbteTipo;
  ptoVta: number;
  cbteNro: number;
  cae: string;
  caeFchVto: string;
  impNeto: number;
  impIVA: number;
  impTotal: number;
  qrUrl: string;
  /** `true` si el comprobante ya había sido emitido en un intento anterior y se recuperó vía FECompConsultar */
  recuperadoDeArca: boolean;
}

function matchesConsultado(
  consultado: ComprobanteConsultado,
  expected: { docNro: string; impTotal: number },
): boolean {
  const sameDoc = String(consultado.docNro) === String(expected.docNro);
  const sameTotal = Math.abs(consultado.impTotal - expected.impTotal) < 0.01;
  return sameDoc && sameTotal && consultado.resultado === "A" && Boolean(consultado.codAutorizacion);
}

export interface EmitirConIdempotenciaOptions {
  arca: Pick<ArcaClient, "cuit" | "ultimoAutorizado" | "solicitarCae" | "consultarComprobante">;
  borrador: BorradorComprobanteInput;
  /** Clave única del borrador confirmado (ej. ID del comprobante en la base de datos) */
  idempotencyKey: string;
  lockProvider: LockProvider;
  stateStore: EmissionStateStore;
  rulesOptions?: ArmarSolicitudOptions;
}

/**
 * Emite un comprobante en ARCA garantizando:
 * 1. Exclusión mutua por (CUIT, punto de venta, tipo) para no chocar números correlativos.
 * 2. Idempotencia en reintentos: si ya hubo un número asignado, consulta `FECompConsultar`
 *    antes de volver a llamar a `FECAESolicitar`, evitando emitir facturas duplicadas.
 */
export async function emitirConIdempotencia(
  opts: EmitirConIdempotenciaOptions,
): Promise<EmisionResultado> {
  // Validación previa fuera del lock para fallar rápido ante errores de reglas
  const preview = armarSolicitudCae(opts.borrador, 1, opts.rulesOptions);
  const { cbteTipo } = determinarTipoComprobante(
    preview.borrador.emisor.condicionIva,
    preview.borrador.receptor.condicionIvaId,
    preview.borrador.clase,
  );
  const ptoVta = preview.borrador.emisor.ptoVta;
  const lockKey = `${preview.borrador.emisor.cuit}:${ptoVta}:${cbteTipo}`;

  return opts.lockProvider.withLock(lockKey, async () => {
    const existing = await opts.stateStore.get(opts.idempotencyKey);
    let cbteNro = existing?.cbteNroAsignado;

    if (cbteNro !== undefined) {
      const yaEmitido = await opts.arca.consultarComprobante(ptoVta, cbteTipo, cbteNro);
      const detPreview = preview.request.detalles[0]!;
      if (
        yaEmitido &&
        matchesConsultado(yaEmitido, {
          docNro: String(detPreview.docNro),
          impTotal: detPreview.impTotal,
        })
      ) {
        const qrUrl = buildArcaQrUrl({
          fecha: yaEmitido.cbteFch,
          cuitEmisor: preview.borrador.emisor.cuit,
          ptoVta,
          tipoCmp: cbteTipo,
          nroCmp: cbteNro,
          importe: yaEmitido.impTotal,
          moneda: yaEmitido.monId,
          cotizacion: yaEmitido.monCotiz,
          tipoDocRec: yaEmitido.docTipo,
          nroDocRec: yaEmitido.docNro,
          cae: yaEmitido.codAutorizacion,
        });

        return {
          letra: preview.letra,
          cbteTipo,
          ptoVta,
          cbteNro,
          cae: yaEmitido.codAutorizacion,
          caeFchVto: yaEmitido.fchVto,
          impNeto: yaEmitido.impNeto,
          impIVA: yaEmitido.impIVA,
          impTotal: yaEmitido.impTotal,
          qrUrl,
          recuperadoDeArca: true,
        };
      }
    }

    const ultimo = await opts.arca.ultimoAutorizado(ptoVta, cbteTipo);
    cbteNro = ultimo + 1;

    // Persistimos el número asignado ANTES de llamar a FECAESolicitar para poder
    // recuperarlo vía FECompConsultar si la red se corta durante la respuesta.
    await opts.stateStore.save(opts.idempotencyKey, { cbteNroAsignado: cbteNro });

    const preparada = armarSolicitudCae(opts.borrador, cbteNro, opts.rulesOptions);
    const resp = await opts.arca.solicitarCae(preparada.request);
    const det = resp.detalles[0]!;

    const qrUrl = buildArcaQrUrl({
      fecha: det.cbteFch,
      cuitEmisor: preparada.borrador.emisor.cuit,
      ptoVta,
      tipoCmp: cbteTipo,
      nroCmp: cbteNro,
      importe: preparada.resumen.impTotal,
      moneda: preparada.borrador.moneda,
      cotizacion: preparada.borrador.cotizacion,
      tipoDocRec: det.docTipo,
      nroDocRec: det.docNro,
      cae: det.cae,
    });

    return {
      letra: preparada.letra,
      cbteTipo,
      ptoVta,
      cbteNro,
      cae: det.cae,
      caeFchVto: det.caeFchVto,
      impNeto: preparada.resumen.impNeto,
      impIVA: preparada.resumen.impIVA,
      impTotal: preparada.resumen.impTotal,
      qrUrl,
      recuperadoDeArca: false,
    };
  });
}
