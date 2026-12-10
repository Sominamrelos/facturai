import fs from "node:fs/promises";
import type { ArcaEnvironment, CbteTipo, MonedaId } from "./constants";
import { assertValidCuit } from "./cuit";
import { PadronA5Client, type PersonaPadron } from "./padron";
import type { SoapTransport } from "./soap";
import {
  FileTicketCache,
  MemoryTicketCache,
  WsaaClient,
  type TicketCache,
  type WsaaCredentials,
} from "./wsaa";
import {
  Wsfev1Client,
  type ComprobanteConsultado,
  type CondicionIvaReceptorInfo,
  type CotizacionInfo,
  type DummyStatus,
  type FeAuth,
  type PuntoVentaInfo,
  type SolicitarCaeInput,
  type SolicitarCaeResult,
} from "./wsfev1";

export interface ArcaClientOptions {
  env: ArcaEnvironment;
  /** CUIT representado (el del emisor que delegó el servicio o el propio en homologación) */
  cuit: string | number;
  credentials: WsaaCredentials;
  ticketCache?: TicketCache;
  ticketCacheDir?: string;
  transport?: SoapTransport;
  timeoutMs?: number;
}

export class ArcaClient {
  readonly env: ArcaEnvironment;
  readonly cuit: string;
  readonly wsaa: WsaaClient;
  readonly wsfev1: Wsfev1Client;
  readonly padronA5: PadronA5Client;

  constructor(options: ArcaClientOptions) {
    this.env = options.env;
    this.cuit = assertValidCuit(options.cuit);

    const cache =
      options.ticketCache ??
      (options.ticketCacheDir
        ? new FileTicketCache(options.ticketCacheDir)
        : new MemoryTicketCache());

    this.wsaa = new WsaaClient({
      env: options.env,
      credentials: options.credentials,
      cache,
      transport: options.transport,
      timeoutMs: options.timeoutMs,
    });

    this.wsfev1 = new Wsfev1Client({
      env: options.env,
      transport: options.transport,
      timeoutMs: options.timeoutMs,
    });

    this.padronA5 = new PadronA5Client({
      env: options.env,
      transport: options.transport,
      timeoutMs: options.timeoutMs,
    });
  }

  /**
   * Crea un `ArcaClient` leyendo certificado y clave privada desde rutas del disco.
   */
  static async fromFiles(options: {
    env: ArcaEnvironment;
    cuit: string | number;
    certPath: string;
    keyPath: string;
    keyPassphrase?: string;
    ticketCacheDir?: string;
    transport?: SoapTransport;
    timeoutMs?: number;
  }): Promise<ArcaClient> {
    const [certPem, keyPem] = await Promise.all([
      fs.readFile(options.certPath, "utf8"),
      fs.readFile(options.keyPath, "utf8"),
    ]);

    return new ArcaClient({
      env: options.env,
      cuit: options.cuit,
      credentials: { certPem, keyPem, keyPassphrase: options.keyPassphrase },
      ticketCacheDir: options.ticketCacheDir,
      transport: options.transport,
      timeoutMs: options.timeoutMs,
    });
  }

  /**
   * Crea un cliente ligero para actuar en nombre de otro CUIT (modelo de delegación SaaS)
   * reutilizando el mismo certificado, WSAA y caché de tickets de la plataforma.
   */
  forCuit(cuitRepresentado: string | number): ArcaClient {
    const clone = Object.create(ArcaClient.prototype) as ArcaClient;
    Object.assign(clone, {
      env: this.env,
      cuit: assertValidCuit(cuitRepresentado),
      wsaa: this.wsaa,
      wsfev1: this.wsfev1,
      padronA5: this.padronA5,
    });
    return clone;
  }

  private async getWsfeAuth(): Promise<FeAuth> {
    const ta = await this.wsaa.getTicket("wsfe");
    return { token: ta.token, sign: ta.sign, cuit: this.cuit };
  }

  private async getPadronAuth(): Promise<FeAuth> {
    const ta = await this.wsaa.getTicket("ws_sr_constancia_inscripcion");
    return { token: ta.token, sign: ta.sign, cuit: this.cuit };
  }

  async estadoServicios(): Promise<{ wsfev1: DummyStatus; padronA5: DummyStatus }> {
    const [wsfev1, padronA5] = await Promise.all([
      this.wsfev1.dummy(),
      this.padronA5.dummy(),
    ]);
    return { wsfev1, padronA5 };
  }

  async ultimoAutorizado(ptoVta: number, cbteTipo: CbteTipo | number): Promise<number> {
    return this.wsfev1.ultimoAutorizado(await this.getWsfeAuth(), ptoVta, cbteTipo);
  }

  async solicitarCae(
    input: SolicitarCaeInput,
    options?: { throwOnRejection?: boolean },
  ): Promise<SolicitarCaeResult> {
    return this.wsfev1.solicitarCae(await this.getWsfeAuth(), input, options);
  }

  async consultarComprobante(
    ptoVta: number,
    cbteTipo: CbteTipo | number,
    cbteNro: number,
  ): Promise<ComprobanteConsultado | null> {
    return this.wsfev1.consultarComprobante(await this.getWsfeAuth(), ptoVta, cbteTipo, cbteNro);
  }

  async puntosDeVenta(): Promise<PuntoVentaInfo[]> {
    return this.wsfev1.puntosDeVenta(await this.getWsfeAuth());
  }

  async condicionesIvaReceptor(
    claseCmp?: "A" | "B" | "C" | "M",
  ): Promise<CondicionIvaReceptorInfo[]> {
    return this.wsfev1.condicionesIvaReceptor(await this.getWsfeAuth(), claseCmp);
  }

  async cotizacion(monId: MonedaId, fchCotiz?: string): Promise<CotizacionInfo> {
    return this.wsfev1.cotizacion(await this.getWsfeAuth(), monId, fchCotiz);
  }

  async consultarPersona(cuitAConsultar: string | number): Promise<PersonaPadron> {
    return this.padronA5.consultarPersona(await this.getPadronAuth(), cuitAConsultar);
  }
}
