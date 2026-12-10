import fs from "node:fs/promises";
import path from "node:path";
import forge from "node-forge";
import { assertValidCuit, formatCuit } from "../src/index";

function parseArgs(argv: string[]): { cuit: string; cn: string; org: string; outDir: string } {
  let cuit = process.env.ARCA_CUIT ?? "";
  let cn = "facturai-homo";
  let org = "FacturAI";
  let outDir = path.resolve(process.cwd(), "../../certs");

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if ((arg === "--cuit" || arg === "-c") && argv[i + 1]) {
      cuit = argv[++i]!;
    } else if (arg === "--cn" && argv[i + 1]) {
      cn = argv[++i]!;
    } else if (arg === "--org" && argv[i + 1]) {
      org = argv[++i]!;
    } else if (arg === "--out" && argv[i + 1]) {
      outDir = path.resolve(argv[++i]!);
    } else if (!arg?.startsWith("-") && !cuit) {
      cuit = arg ?? "";
    }
  }

  return { cuit, cn, org, outDir };
}

async function main() {
  const { cuit, cn, org, outDir } = parseArgs(process.argv.slice(2));
  if (!cuit) {
    console.error("Uso: pnpm arca:generar-csr -- --cuit 20123456789 [--cn facturai-homo]");
    process.exit(1);
  }

  const normalizedCuit = assertValidCuit(cuit);
  console.log(`Generando clave RSA 2048 bits y CSR para CUIT ${formatCuit(normalizedCuit)}...`);

  const keys = forge.pki.rsa.generateKeyPair(2048);
  const csr = forge.pki.createCertificationRequest();
  csr.publicKey = keys.publicKey;
  csr.setSubject([
    { name: "countryName", value: "AR" },
    { name: "organizationName", value: org },
    { name: "commonName", value: cn },
    { type: "2.5.4.5", value: `CUIT ${normalizedCuit}` },
  ]);
  csr.sign(keys.privateKey, forge.md.sha256.create());

  const keyPem = forge.pki.privateKeyToPem(keys.privateKey);
  const csrPem = forge.pki.certificationRequestToPem(csr);

  await fs.mkdir(outDir, { recursive: true });
  const keyPath = path.join(outDir, "privada.key");
  const csrPath = path.join(outDir, "pedido.csr");

  await fs.writeFile(keyPath, keyPem, { encoding: "utf8", mode: 0o600 });
  await fs.writeFile(csrPath, csrPem, { encoding: "utf8" });

  console.log("\n✅ Archivos generados (ignorados por git):");
  console.log(`   Clave privada: ${keyPath}`);
  console.log(`   Pedido CSR:    ${csrPath}`);
  console.log("\nPróximos pasos en ARCA (Homologación):");
  console.log("1. Ingresá con tu clave fiscal a 'WSASS – Autogestión Certificados Homologación'.");
  console.log("2. Creá un nuevo certificado pegando el contenido de certs/pedido.csr.");
  console.log("3. Guardá el certificado descargado como certs/homologacion.crt.");
  console.log("4. En WSASS, autorizá el certificado para los servicios 'wsfe' y 'ws_sr_constancia_inscripcion'.");
  console.log("5. Cargá tu CUIT en .env y corré: pnpm arca:emitir-prueba");
}

main().catch((err) => {
  console.error("Error generando CSR:", err);
  process.exit(1);
});
