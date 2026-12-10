"use client";

import type {
  ClienteRecord,
  ComprobanteRecord,
  EmisorProfile,
  ResumenFacturacion,
} from "@facturai/agent";
import type { AuthUser } from "@facturai/db";
import { useRouter } from "next/navigation";
import { AuthView } from "./AuthView";
import { FacturaiApp } from "./FacturaiApp";

export interface InitialSessionPayload {
  user: AuthUser;
  emisor: EmisorProfile;
  clientes: ClienteRecord[];
  comprobantes: ComprobanteRecord[];
  resumen: ResumenFacturacion;
  runtime: {
    arcaMode: "arca-homologacion" | "arca-produccion" | "sandbox-demo";
    llmConfigured: boolean;
    llmProvider: string;
    dbDriver: "postgres" | "pglite";
    whatsappConfigured: boolean;
  };
}

export function AppEntry({
  initialSession,
  dbDriver,
}: {
  initialSession: InitialSessionPayload | null;
  dbDriver: "postgres" | "pglite";
}) {
  const router = useRouter();

  if (!initialSession) {
    return (
      <AuthView
        dbDriver={dbDriver}
        onAuthenticated={() => {
          router.refresh();
          window.location.reload();
        }}
      />
    );
  }

  return <FacturaiApp initialData={initialSession} />;
}
