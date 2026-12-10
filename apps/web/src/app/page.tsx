import { AppEntry } from "@/components/AppEntry";
import { getAuthenticatedContext, getRuntimeInfo } from "@/lib/server";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const [ctx, runtime] = await Promise.all([getAuthenticatedContext(), getRuntimeInfo()]);

  if (!ctx) {
    return <AppEntry initialSession={null} dbDriver={runtime.dbDriver} />;
  }

  const [emisor, clientes, comprobantes, resumen] = await Promise.all([
    ctx.repo.getEmisor(),
    ctx.repo.buscarClientes(""),
    ctx.repo.listarComprobantes({ limite: 50 }),
    ctx.repo.resumenFacturacion("mes_actual"),
  ]);

  return (
    <AppEntry
      dbDriver={runtime.dbDriver}
      initialSession={{
        user: ctx.session.user,
        emisor,
        clientes,
        comprobantes,
        resumen,
        runtime,
      }}
    />
  );
}
