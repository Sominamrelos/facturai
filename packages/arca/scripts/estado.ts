import { PadronA5Client, Wsfev1Client, type ArcaEnvironment } from "../src/index";

const env = (process.env.ARCA_ENV as ArcaEnvironment | undefined) ?? "homologacion";

async function main() {
  console.log(`Consultando estado de ARCA (${env})...`);

  const wsfe = new Wsfev1Client({ env });
  const padron = new PadronA5Client({ env });

  const [wsfeStatus, padronStatus] = await Promise.all([wsfe.dummy(), padron.dummy()]);

  console.log("\nWSFEv1 (Facturación Electrónica):");
  console.table(wsfeStatus);

  console.log("Padrón A5 (Constancia de Inscripción):");
  console.table(padronStatus);
}

main().catch((err) => {
  console.error("Error consultando ARCA:", err);
  process.exit(1);
});
