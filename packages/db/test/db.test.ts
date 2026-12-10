import { runFacturaiAgent } from "@facturai/agent";
import { CONDICION_IVA_RECEPTOR, DOC_TIPO } from "@facturai/arca";
import { afterEach, describe, expect, it } from "vitest";
import {
  AuthError,
  AuthService,
  createFacturaiDb,
  DEMO_ACCOUNT,
  hashPassword,
  seedDemoAccount,
  TenantFacturaiRepository,
  verifyPassword,
  type DbHandle,
} from "../src/index";

let activeHandle: DbHandle | null = null;

afterEach(async () => {
  if (activeHandle) {
    await activeHandle.close();
    activeHandle = null;
  }
});

describe("@facturai/db (PostgreSQL + Drizzle + Auth multi-tenant)", () => {
  it("hashea y verifica contraseñas con scrypt y rechaza contraseñas incorrectas", async () => {
    const hash = await hashPassword("mi-clave-segura-2026");
    expect(hash.startsWith("scrypt$")).toBe(true);
    expect(await verifyPassword("mi-clave-segura-2026", hash)).toBe(true);
    expect(await verifyPassword("otra-clave", hash)).toBe(false);
  });

  it("registra usuario + emisor fiscal, valida sesión y cierra sesión correctamente", async () => {
    activeHandle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    const auth = new AuthService(activeHandle.db);

    // CUIT inválido rechazado
    await expect(
      auth.register({
        email: "bad@test.ar",
        password: "password123",
        nombre: "Mal Cuit",
        cuit: "20-12345678-0",
        razonSocial: "Mal Cuit",
        condicionIva: "monotributo",
        ptoVta: 1,
      }),
    ).rejects.toBeInstanceOf(AuthError);

    const reg = await auth.register({
      email: "martina@estudio.ar",
      password: "password123",
      nombre: "Martina Silva",
      cuit: "27-36123456-7",
      razonSocial: "Martina Silva",
      condicionIva: "monotributo",
      ptoVta: 4,
      categoriaMonotributo: "C",
    });

    expect(reg.context.user.email).toBe("martina@estudio.ar");
    expect(reg.context.emisor.cuit).toBe("27361234567");
    expect(reg.context.emisor.ptoVta).toBe(4);

    // Sesión válida
    const validated = await auth.validateSession(reg.sessionToken);
    expect(validated?.user.id).toBe(reg.context.user.id);
    expect(validated?.emisorId).toBe(reg.context.emisorId);

    // Logout invalida la sesión inmediatamente
    await auth.logout(reg.sessionToken);
    expect(await auth.validateSession(reg.sessionToken)).toBeNull();

    // Login vuelve a emitir sesión válida
    const logged = await auth.login("martina@estudio.ar", "password123");
    expect(logged.context.user.id).toBe(reg.context.user.id);
    expect(await auth.validateSession(logged.sessionToken)).not.toBeNull();
  });

  it("garantiza aislamiento estricto multi-tenant entre dos emisores en PostgreSQL", async () => {
    activeHandle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    const auth = new AuthService(activeHandle.db);

    const tenantA = await auth.register({
      email: "a@tenant.ar",
      password: "password123",
      nombre: "Emisor A",
      cuit: "20345678914",
      razonSocial: "Emisor A",
      condicionIva: "monotributo",
      ptoVta: 1,
    });

    const tenantB = await auth.register({
      email: "b@tenant.ar",
      password: "password123",
      nombre: "Emisor B",
      cuit: "30715432109",
      razonSocial: "Emisor B SRL",
      condicionIva: "responsable_inscripto",
      ptoVta: 2,
    });

    const repoA = new TenantFacturaiRepository({
      db: activeHandle.db,
      emisorId: tenantA.context.emisorId,
    });
    const repoB = new TenantFacturaiRepository({
      db: activeHandle.db,
      emisorId: tenantB.context.emisorId,
    });

    await repoA.guardarCliente({
      nombre: "Cliente Secreto A",
      docTipo: DOC_TIPO.CUIT,
      docNro: "20289123459",
      condicionIvaId: CONDICION_IVA_RECEPTOR.RESPONSABLE_MONOTRIBUTO,
    });

    // Agente de Tenant A prepara un borrador persistido en PostgreSQL
    const turn = await runFacturaiAgent({
      store: repoA,
      messages: [
        { role: "user", content: "Facturale a Cliente Secreto A 95.000 por asesoría de diciembre" },
      ],
    });
    const draftA = turn.draftCreated!;
    expect(draftA).toBeDefined();
    expect(draftA.impTotal).toBe(95000);

    // Tenant B NO puede ver ni los clientes ni el comprobante ni confirmarlo ni cancelarlo
    expect(await repoB.buscarClientes("")).toHaveLength(0);
    expect(await repoB.listarComprobantes()).toHaveLength(0);
    expect(await repoB.obtenerComprobante(draftA.id)).toBeNull();
    await expect(repoB.confirmarYEmitir(draftA.id)).rejects.toThrow(/no encontrado/i);
    await expect(repoB.cancelarBorrador(draftA.id)).rejects.toThrow(/no encontrado/i);

    // Tenant A SÍ puede confirmar y emitir; reconfirmar es idempotente
    const issued = await repoA.confirmarYEmitir(draftA.id);
    expect(issued.comprobante.estado).toBe("emitido");
    expect(issued.comprobante.cbteNro).toBe(1);
    expect(issued.comprobante.cae).toMatch(/^\d{14}$/);
    expect(issued.comprobante.auditLog.some((l) => l.action === "confirmado_y_emitido")).toBe(true);

    const replay = await repoA.confirmarYEmitir(draftA.id);
    expect(replay.emision.recuperadoDeArca).toBe(true);
    expect(replay.comprobante.cae).toBe(issued.comprobante.cae);
    expect(replay.comprobante.cbteNro).toBe(1);
  });

  it("seedDemoAccount es idempotente y permite iniciar sesión con la cuenta demo", async () => {
    activeHandle = await createFacturaiDb({ pgliteDataDir: "memory://" });
    const first = await seedDemoAccount(activeHandle.db);
    const second = await seedDemoAccount(activeHandle.db);
    expect(first.emisorId).toBe(second.emisorId);

    const auth = new AuthService(activeHandle.db);
    const session = await auth.login(DEMO_ACCOUNT.email, DEMO_ACCOUNT.password);
    const repo = new TenantFacturaiRepository({
      db: activeHandle.db,
      emisorId: session.context.emisorId,
    });

    const clientes = await repo.buscarClientes("");
    const comprobantes = await repo.listarComprobantes();
    expect(clientes).toHaveLength(4);
    expect(comprobantes).toHaveLength(3);
  });
});
