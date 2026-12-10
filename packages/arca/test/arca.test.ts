import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import forge from "node-forge";
import { describe, expect, it, vi } from "vitest";
import {
  ArcaSoapFaultError,
  ArcaValidationError,
  buildArcaQrUrl,
  buildFecaeDetXml,
  buildTraXml,
  CBTE_TIPO,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  FileTicketCache,
  formatCuit,
  isValidCuit,
  MONEDA,
  normalizeCuit,
  PadronA5Client,
  parseArcaQrUrl,
  signTraCmsBase64,
  WsaaClient,
  Wsfev1Client,
  type SoapTransport,
} from "../src/index";

function generateTestSelfSignedCert(): { certPem: string; keyPem: string } {
  const keys = forge.pki.rsa.generateKeyPair(2048);
  const cert = forge.pki.createCertificate();
  cert.publicKey = keys.publicKey;
  cert.serialNumber = "01";
  cert.validity.notBefore = new Date(Date.now() - 60_000);
  cert.validity.notAfter = new Date(Date.now() + 86_400_000);
  const attrs = [{ name: "commonName", value: "facturai-test" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(keys.privateKey, forge.md.sha256.create());

  return {
    certPem: forge.pki.certificateToPem(cert),
    keyPem: forge.pki.privateKeyToPem(keys.privateKey),
  };
}

describe("cuit", () => {
  it("valida y formatea CUITs argentinos con dígito verificador Módulo 11", () => {
    // CUIT público oficial de AFIP/ARCA
    expect(isValidCuit("33-69345023-9")).toBe(true);
    expect(isValidCuit("30-50000173-5")).toBe(true);
    expect(normalizeCuit("33-69345023-9")).toBe("33693450239");
    expect(formatCuit("33693450239")).toBe("33-69345023-9");
  });

  it("rechaza CUITs inválidos", () => {
    expect(isValidCuit("33-69345023-0")).toBe(false);
    expect(isValidCuit("12345")).toBe(false);
    expect(isValidCuit("")).toBe(false);
  });
});

describe("qr ARCA", () => {
  it("genera y decodifica la URL oficial según QRespecificaciones v1", () => {
    const url = buildArcaQrUrl({
      fecha: "20261209",
      cuitEmisor: "33-69345023-9",
      ptoVta: 3,
      tipoCmp: CBTE_TIPO.FACTURA_C,
      nroCmp: 125,
      importe: 85000,
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      tipoDocRec: DOC_TIPO.CUIT,
      nroDocRec: "30-50000173-5",
      cae: "76501234567890",
    });

    expect(url.startsWith("https://www.afip.gob.ar/fe/qr/?p=")).toBe(true);
    const parsed = parseArcaQrUrl(url);
    expect(parsed).toEqual({
      ver: 1,
      fecha: "2026-12-09",
      cuit: 33693450239,
      ptoVta: 3,
      tipoCmp: 11,
      nroCmp: 125,
      importe: 85000,
      moneda: "PES",
      ctz: 1,
      tipoDocRec: 80,
      nroDocRec: 30500001735,
      tipoCodAut: "E",
      codAut: 76501234567890,
    });
  });

  it("omite tipoDocRec y nroDocRec cuando el receptor no está identificado", () => {
    const url = buildArcaQrUrl({
      fecha: "2026-12-09",
      cuitEmisor: "33693450239",
      ptoVta: 1,
      tipoCmp: CBTE_TIPO.FACTURA_C,
      nroCmp: 1,
      importe: 100,
      moneda: MONEDA.PESOS,
      cotizacion: 1,
      tipoDocRec: DOC_TIPO.SIN_IDENTIFICAR,
      nroDocRec: 0,
      cae: "76501234567890",
    });

    const parsed = parseArcaQrUrl(url);
    expect(parsed.tipoDocRec).toBeUndefined();
    expect(parsed.nroDocRec).toBeUndefined();
  });
});

describe("wsaa", () => {
  const testCreds = generateTestSelfSignedCert();

  it("genera un TRA válido y lo firma como CMS/PKCS#7 verificable con OpenSSL", async () => {
    const tra = buildTraXml("wsfe", { now: new Date("2026-12-09T15:00:00Z") });
    expect(tra).toContain("<service>wsfe</service>");
    expect(tra).toContain("-03:00</generationTime>");

    const cmsBase64 = signTraCmsBase64(tra, testCreds);
    const cmsDer = Buffer.from(cmsBase64, "base64");

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "facturai-cms-"));
    try {
      const cmsPath = path.join(tmpDir, "tra.cms");
      await fs.writeFile(cmsPath, cmsDer);
      const verified = execFileSync(
        "openssl",
        ["cms", "-verify", "-noverify", "-inform", "DER", "-in", cmsPath],
        { encoding: "utf8" },
      );
      expect(verified).toBe(tra);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("cachea tickets, deduplica pedidos concurrentes y persiste en disco", async () => {
    const expiration = new Date(Date.now() + 12 * 60 * 60 * 1000).toISOString();
    const loginResponseXml = `<?xml version="1.0" encoding="UTF-8"?>
      <soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
        <soapenv:Body>
          <loginCmsResponse xmlns="http://wsaa.view.sua.dvadac.desein.afip.gov">
            <loginCmsReturn>&lt;loginTicketResponse version="1.0"&gt;
              &lt;header&gt;
                &lt;generationTime&gt;2026-12-09T12:00:00-03:00&lt;/generationTime&gt;
                &lt;expirationTime&gt;${expiration}&lt;/expirationTime&gt;
              &lt;/header&gt;
              &lt;credentials&gt;
                &lt;token&gt;TOKEN_OK&lt;/token&gt;
                &lt;sign&gt;SIGN_OK&lt;/sign&gt;
              &lt;/credentials&gt;
            &lt;/loginTicketResponse&gt;</loginCmsReturn>
          </loginCmsResponse>
        </soapenv:Body>
      </soapenv:Envelope>`;

    const transport = vi.fn<SoapTransport>(async () => ({
      statusCode: 200,
      rawXml: loginResponseXml,
    }));

    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), "facturai-ta-"));
    try {
      const cache = new FileTicketCache(tmpDir);
      const wsaa = new WsaaClient({
        env: "homologacion",
        credentials: testCreds,
        cache,
        transport,
      });

      // Dos pedidos en paralelo -> solo una llamada SOAP
      const [t1, t2] = await Promise.all([wsaa.getTicket("wsfe"), wsaa.getTicket("wsfe")]);
      expect(t1.token).toBe("TOKEN_OK");
      expect(t2.sign).toBe("SIGN_OK");
      expect(transport).toHaveBeenCalledTimes(1);

      // Nueva instancia compartiendo el mismo FileTicketCache -> lee del disco sin llamar a WSAA
      const wsaa2 = new WsaaClient({
        env: "homologacion",
        credentials: testCreds,
        cache,
        transport,
      });
      const t3 = await wsaa2.getTicket("wsfe");
      expect(t3.token).toBe("TOKEN_OK");
      expect(transport).toHaveBeenCalledTimes(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it("propaga SOAP Faults tipados de WSAA", async () => {
    const faultTransport: SoapTransport = async () => ({
      statusCode: 500,
      rawXml: `<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/">
        <soapenv:Body>
          <soapenv:Fault>
            <faultcode>ns1:coe.alreadyAuthenticated</faultcode>
            <faultstring>El CEE ya posee un TA valido para el acceso al WSN solicitado</faultstring>
          </soapenv:Fault>
        </soapenv:Body>
      </soapenv:Envelope>`,
    });

    const wsaa = new WsaaClient({
      env: "homologacion",
      credentials: testCreds,
      transport: faultTransport,
    });

    await expect(wsaa.getTicket("wsfe")).rejects.toBeInstanceOf(ArcaSoapFaultError);
  });
});

describe("wsfev1", () => {
  const auth = { token: "t", sign: "s", cuit: "33693450239" };

  it("serializa FECAEDetRequest respetando el orden XSD del WSDL (incluyendo CondicionIVAReceptorId)", () => {
    const xml = buildFecaeDetXml({
      concepto: CONCEPTO.SERVICIOS,
      docTipo: DOC_TIPO.SIN_IDENTIFICAR,
      docNro: 0,
      cbteDesde: 10,
      cbteHasta: 10,
      cbteFch: "20261209",
      impTotal: 85000,
      impTotConc: 0,
      impNeto: 85000,
      impOpEx: 0,
      impTrib: 0,
      impIVA: 0,
      fchServDesde: "20261101",
      fchServHasta: "20261130",
      fchVtoPago: "20261209",
      monId: MONEDA.PESOS,
      monCotiz: 1,
      condicionIvaReceptorId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
    });

    const order = [
      "<Concepto>2</Concepto>",
      "<DocTipo>99</DocTipo>",
      "<ImpIVA>0</ImpIVA>",
      "<FchServDesde>20261101</FchServDesde>",
      "<MonId>PES</MonId>",
      "<MonCotiz>1</MonCotiz>",
      "<CondicionIVAReceptorId>5</CondicionIVAReceptorId>",
    ];

    let lastIndex = -1;
    for (const token of order) {
      const idx = xml.indexOf(token);
      expect(idx).toBeGreaterThan(lastIndex);
      lastIndex = idx;
    }
  });

  it("emite una Factura C y parsea el CAE como string", async () => {
    const transport: SoapTransport = async () => ({
      statusCode: 200,
      rawXml: `<?xml version="1.0" encoding="utf-8"?>
        <soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
          <soap:Body>
            <FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/">
              <FECAESolicitarResult>
                <FeCabResp>
                  <Cuit>33693450239</Cuit>
                  <PtoVta>3</PtoVta>
                  <CbteTipo>11</CbteTipo>
                  <FchProceso>20261209180000</FchProceso>
                  <CantReg>1</CantReg>
                  <Resultado>A</Resultado>
                  <Reproceso>N</Reproceso>
                </FeCabResp>
                <FeDetResp>
                  <FECAEDetResponse>
                    <Concepto>2</Concepto>
                    <DocTipo>99</DocTipo>
                    <DocNro>0</DocNro>
                    <CbteDesde>125</CbteDesde>
                    <CbteHasta>125</CbteHasta>
                    <CbteFch>20261209</CbteFch>
                    <Resultado>A</Resultado>
                    <CAE>76501234567890</CAE>
                    <CAEFchVto>20261219</CAEFchVto>
                  </FECAEDetResponse>
                </FeDetResp>
              </FECAESolicitarResult>
            </FECAESolicitarResponse>
          </soap:Body>
        </soap:Envelope>`,
    });

    const wsfe = new Wsfev1Client({ env: "homologacion", transport });
    const res = await wsfe.solicitarCae(auth, {
      ptoVta: 3,
      cbteTipo: CBTE_TIPO.FACTURA_C,
      detalles: [
        {
          concepto: CONCEPTO.SERVICIOS,
          docTipo: DOC_TIPO.SIN_IDENTIFICAR,
          docNro: 0,
          cbteDesde: 125,
          cbteHasta: 125,
          cbteFch: "20261209",
          impTotal: 85000,
          impTotConc: 0,
          impNeto: 85000,
          impOpEx: 0,
          impTrib: 0,
          impIVA: 0,
          fchServDesde: "20261101",
          fchServHasta: "20261130",
          fchVtoPago: "20261209",
          monId: MONEDA.PESOS,
          monCotiz: 1,
          condicionIvaReceptorId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
        },
      ],
    });

    expect(res.resultado).toBe("A");
    expect(res.detalles[0]?.cae).toBe("76501234567890");
    expect(res.detalles[0]?.caeFchVto).toBe("20261219");
  });

  it("traduce errores RG 5616 (10246) a mensajes claros al rechazar", async () => {
    const transport: SoapTransport = async () => ({
      statusCode: 200,
      rawXml: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
        <soap:Body>
          <FECAESolicitarResponse xmlns="http://ar.gov.afip.dif.FEV1/">
            <FECAESolicitarResult>
              <FeCabResp><Resultado>R</Resultado></FeCabResp>
              <FeDetResp>
                <FECAEDetResponse>
                  <Resultado>R</Resultado>
                  <Observaciones>
                    <Obs><Code>10246</Code><Msg>Campo Condicion Frente al IVA del receptor es obligatorio</Msg></Obs>
                  </Observaciones>
                </FECAEDetResponse>
              </FeDetResp>
            </FECAESolicitarResult>
          </FECAESolicitarResponse>
        </soap:Body>
      </soap:Envelope>`,
    });

    const wsfe = new Wsfev1Client({ env: "homologacion", transport });
    await expect(
      wsfe.solicitarCae(auth, {
        ptoVta: 1,
        cbteTipo: CBTE_TIPO.FACTURA_C,
        detalles: [
          {
            concepto: CONCEPTO.PRODUCTOS,
            docTipo: DOC_TIPO.SIN_IDENTIFICAR,
            docNro: 0,
            cbteDesde: 1,
            cbteHasta: 1,
            cbteFch: "20261209",
            impTotal: 100,
            impTotConc: 0,
            impNeto: 100,
            impOpEx: 0,
            impTrib: 0,
            impIVA: 0,
            monId: MONEDA.PESOS,
            monCotiz: 1,
            condicionIvaReceptorId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
          },
        ],
      }),
    ).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ArcaValidationError &&
        err.issues[0]?.code === 10246 &&
        Boolean(err.issues[0]?.friendlyMessage?.includes("RG 5616"))
      );
    });
  });

  it("devuelve null en FECompConsultar cuando ARCA responde código 602 (sin resultados)", async () => {
    const transport: SoapTransport = async () => ({
      statusCode: 200,
      rawXml: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
        <soap:Body>
          <FECompConsultarResponse xmlns="http://ar.gov.afip.dif.FEV1/">
            <FECompConsultarResult>
              <Errors><Err><Code>602</Code><Msg>Sin Resultados</Msg></Err></Errors>
            </FECompConsultarResult>
          </FECompConsultarResponse>
        </soap:Body>
      </soap:Envelope>`,
    });

    const wsfe = new Wsfev1Client({ env: "homologacion", transport });
    const result = await wsfe.consultarComprobante(auth, 1, CBTE_TIPO.FACTURA_C, 999);
    expect(result).toBeNull();
  });
});

describe("padron A5", () => {
  it("parsea un contribuyente Monotributista e infiere CondicionIVAReceptorId = 6", async () => {
    const transport: SoapTransport = async () => ({
      statusCode: 200,
      rawXml: `<soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/">
        <soap:Body>
          <ns2:getPersona_v2Response xmlns:ns2="http://a5.soap.ws.server.puc.sr/">
            <personaReturn>
              <datosGenerales>
                <apellido>PEREZ</apellido>
                <nombre>JUAN</nombre>
                <estadoClave>ACTIVO</estadoClave>
                <idPersona>33693450239</idPersona>
                <tipoPersona>FISICA</tipoPersona>
                <domicilioFiscal>
                  <direccion>AV CORRIENTES 1234</direccion>
                  <localidad>CABA</localidad>
                  <descripcionProvincia>CIUDAD AUTONOMA BUENOS AIRES</descripcionProvincia>
                  <codPostal>1043</codPostal>
                </domicilioFiscal>
              </datosGenerales>
              <datosMonotributo>
                <categoriaMonotributo>
                  <descripcionCategoria>CATEGORIA D</descripcionCategoria>
                </categoriaMonotributo>
                <impuesto>
                  <idImpuesto>20</idImpuesto>
                  <descripcionImpuesto>MONOTRIBUTO</descripcionImpuesto>
                  <estadoImpuesto>ACTIVO</estadoImpuesto>
                </impuesto>
              </datosMonotributo>
            </personaReturn>
          </ns2:getPersona_v2Response>
        </soap:Body>
      </soap:Envelope>`,
    });

    const padron = new PadronA5Client({ env: "homologacion", transport });
    const persona = await padron.consultarPersona(
      { token: "t", sign: "s", cuit: "33693450239" },
      "33-69345023-9",
    );

    expect(persona.nombreCompleto).toBe("PEREZ, JUAN");
    expect(persona.esMonotributista).toBe(true);
    expect(persona.categoriaMonotributo).toBe("CATEGORIA D");
    expect(persona.condicionIvaReceptorId).toBe(CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO);
    expect(persona.domicilioFiscal?.direccion).toBe("AV CORRIENTES 1234");
  });
});
