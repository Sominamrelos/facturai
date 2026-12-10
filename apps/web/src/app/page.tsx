import { FacturaiApp } from "@/components/FacturaiApp";
import { getWorkspaceStore } from "@/lib/store";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const store = getWorkspaceStore();
  const [emisor, clientes, comprobantes, resumen, runtime] = await Promise.all([
    store.getEmisor(),
    store.buscarClientes(""),
    store.listarComprobantes({ limite: 50 }),
    store.resumenFacturacion("mes_actual"),
    store.getRuntimeInfo(),
  ]);

  return (
    <FacturaiApp
      initialData={{
        emisor,
        clientes,
        comprobantes,
        resumen,
        runtime,
      }}
    />
  );
}
