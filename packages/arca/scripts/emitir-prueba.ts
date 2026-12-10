import fs from "node:fs";
import path from "node:path";
import {
  ArcaClient,
  buildArcaQrUrl,
  CBTE_TIPO,
  CONCEPTO,
  CONDICION_IVA_RECEPTOR,
  DOC_TIPO,
  MONEDA,
  type ArcaEnvironment,
} from "../src/index";

function loadDotEnvIfPresent() {
  const envPath = path.resolve(process.cwd(), "../../.env");
  if (!fs.existsSync(envPath)) return;
  for (const line of fs.readFileSync(envPath, "utf8").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim();
    if (!(key in process.env)) {
      process.env[key] = val;
    }
  }
}

function todayArgentinaYyyymmdd(): string {
  const ar = new Date(Date.now() - 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${ar.getUTCFullYear()}${pad(ar.getUTCMonth() + 1)}${pad(ar.getUTCDate())}`;
}

async function main() {
  loadDotEnvIfPresent();

  const env = (process.env.ARCA_ENV as ArcaEnvironment | undefined) ?? "homologacion";
  if (env !== "homologacion" && process.env.ALLOW_PRODUCTION !== "true") {
    throw new Error(
      "Este script es solo para homologación. Si realmente querés correrlo en producción definí ALLOW_PRODUCTION=true.",
    );
  }

  const cuit = process.env.ARCA_CUIT;
  const certPath = process.env.ARCA_CERT_PATH;
  const keyPath = process.env.ARCA_KEY_PATH;
  const ptoVta = Number(process.env.ARCA_PTO_VTA ?? "1");
  const ticketCacheDir = process.env.ARCA_TICKET_CACHE_DIR ?? "../../.arca-cache";

  if (!cuit || !certPath || !keyPath) {
    console.error("Faltan variables en .env: ARCA_CUIT, ARCA_CERT_PATH y ARCA_KEY_PATH.");
    console.error("Copiá .env.example a .env y cargá tu certificado de homologación (WSASS).");
    process.exit(1);
  }

  const rootDir = path.resolve(process.cwd(), "../..");
  const client = await ArcaClient.fromFiles({
    env,
    cuit,
    certPath: path.resolve(rootDir, certPath),
    keyPath: path.resolve(rootDir, keyPath),
    ticketCacheDir: path.resolve(rootDir, ticketCacheDir),
  });

  console.log(`1. Autenticando con WSAA (${env}) y consultando último comprobante...`);
  const ultimo = await client.ultimoAutorizado(ptoVta, CBTE_TIPO.FACTURA_C);
  const siguiente = ultimo + 1;
  const fecha = todayArgentinaYyyymmdd();
  console.log(`   Último Factura C PV ${ptoVta}: ${ultimo} -> emitiendo #${siguiente}`);

  const importe = 100;
  console.log("2. Solicitando CAE para Factura C de prueba ($100, Consumidor Final)...");
  const resp = await client.solicitarCae({
    ptoVta,
    cbteTipo: CBTE_TIPO.FACTURA_C,
    detalles: [
      {
        concepto: CONCEPTO.SERVICIOS,
        docTipo: DOC_TIPO.SIN_IDENTIFICAR,
        docNro: 0,
        cbteDesde: siguiente,
        cbteHasta: siguiente,
        cbteFch: fecha,
        impTotal: importe,
        impTotConc: 0,
        impNeto: importe,
        impOpEx: 0,
        impTrib: 0,
        impIVA: 0,
        fchServDesde: fecha,
        fchServHasta: fecha,
        fchVtoPago: fecha,
        monId: MONEDA.PESOS,
        monCotiz: 1,
        condicionIvaReceptorId: CONDICION_IVA_RECEPTOR.CONSUMIDOR_FINAL,
      },
    ],
  });

  const det = resp.detalles[0]!;
  const qrUrl = buildArcaQrUrl({
    fecha,
    cuitEmisor: client.cuit,
    ptoVta,
    tipoCmp: CBTE_TIPO.FACTURA_C,
    nroCmp: siguiente,
    importe,
    moneda: MONEDA.PESOS,
    cotizacion: 1,
    cae: det.cae,
  });

  console.log("\n✅ Factura C de prueba emitida con éxito!");
  console.log(`   Comprobante: ${String(ptoVta).padStart(4, "0")}-${String(siguiente).padStart(8, "0")}`);
  console.log(`   CAE:         ${det.cae}`);
  console.log(`   Vto. CAE:    ${det.caeFchVto}`);
  console.log(`   QR URL:      ${qrUrl}`);

  console.log("\n3. Verificando con FECompConsultar...");
  const consultado = await client.consultarComprobante(ptoVta, CBTE_TIPO.FACTURA_C, siguiente);
  console.log(`   Verificado en ARCA: CAE=${consultado?.codAutorizacion}, Total=${consultado?.impTotal}`);
}

main().catch((err) => {
  console.error("Error emitiendo factura de prueba:", err);
  process.exit(1);
});
