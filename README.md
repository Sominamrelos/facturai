# FacturAI

Asistente conversacional de facturación electrónica para **ARCA (ex-AFIP)** escrito 100% en **TypeScript**.

## Estructura del monorepo

```text
facturai/
├── apps/
│   └── web/          # Next.js (App Router): auth multi-tenant, chat, vista previa fiscal con confirmación por botón, PDF y diagnóstico ARCA
└── packages/
    ├── arca/         # Cliente SOAP propio para ARCA: WSAA (CMS/PKCS#7), WSFEv1, Padrón A5 y QR
    ├── invoicing/    # Reglas determinísticas (A/B/C/M, RG 5616, IVA) y emisión idempotente
    ├── db/           # PostgreSQL + Drizzle ORM, sesiones HttpOnly (scrypt), repositorio multi-tenant y migraciones
    ├── agent/        # Agente Vercel AI SDK (Gemini / OpenAI / Claude + modo demo local) con tools de solo lectura/borrador
    └── pdf/          # Generador de PDF A4 fiscal con código QR oficial ARCA (RG 4892)
```

## Decisiones técnicas destacadas

- **El agente nunca puede emitir**: no existe una tool de emisión. El LLM solo consulta datos y crea borradores validados; la llamada a ARCA ocurre únicamente cuando el usuario presiona **Confirmar y emitir en ARCA** (`POST /api/comprobantes/:id/confirmar`).
- **Aislamiento multi-tenant sobre PostgreSQL + Drizzle**: autenticación propia con hashing `scrypt` + sesiones opacas `HttpOnly` (SHA-256 en DB). Todas las consultas y operaciones filtran estrictamente por `emisorId`.
- **PostgreSQL sin fricción**: conectá cualquier PostgreSQL vía `DATABASE_URL` (incluido `docker-compose.yml` con Postgres 16) o corré en desarrollo/tests sin configuración gracias al driver embebido `@electric-sql/pglite` compartiendo el mismo esquema SQL.
- **Sin intermediarios**: conexión directa a los Web Services SOAP de ARCA en TypeScript puro.
- **Firma CMS/PKCS#7 en JS puro** (`node-forge`), sin depender del binario `openssl` en runtime.
- **Compatibilidad TLS con Node 22 / OpenSSL 3**: el agente HTTPS usa `ciphers: "DEFAULT:!DH"` para evitar `ERR_SSL_DH_KEY_TOO_SMALL` en `servicios1.afip.gov.ar` sin degradar el nivel de seguridad TLS.
- **Cumplimiento RG 5616**: soporta y valida `CondicionIVAReceptorId` (obligatorio desde el 1/12/2026) antes de enviar la solicitud a ARCA.
- **Emisión idempotente persistida en DB**: lock por `(CUIT, punto de venta, tipo)`, reserva de `cbte_nro_asignado` en PostgreSQL y recuperación automática vía `FECompConsultar`.
- **Proveedor LLM intercambiable**: configurá `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY` o `ANTHROPIC_API_KEY` (o probalo sin API key con el motor demo local).

## Inicio rápido

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev
```

Al abrir la app podés ingresar en un clic con la cuenta demo (`demo@facturai.ar` / `demo1234`) o registrar tu propia cuenta con tu CUIT.

### Levantar PostgreSQL 16 con Docker (opcional)

```bash
docker compose up -d
# Agregá DATABASE_URL=postgresql://facturai:facturai_dev_password@localhost:5432/facturai en .env
pnpm --filter @facturai/db db:push
```

### Verificar conectividad en vivo con ARCA (sin certificado)

```bash
pnpm arca:estado
```

### Emitir una Factura C real en homologación

1. Generá tu clave privada y el CSR (reemplazá `20123456789` por tu CUIT):

   ```bash
   mkdir -p certs
   openssl genrsa -out certs/privada.key 2048
   openssl req -new -key certs/privada.key -subj "/C=AR/O=FacturAI/CN=facturai-homo/serialNumber=CUIT 20123456789" -out certs/pedido.csr
   ```

2. Entrá con tu clave fiscal a **WSASS – Autogestión Certificados Homologación** en ARCA, pegá el contenido de `certs/pedido.csr`, descargá el certificado y guardalo como `certs/homologacion.crt`.
3. En WSASS, autorizá ese certificado para los servicios `wsfe` (y opcionalmente `ws_sr_constancia_inscripcion`).
4. Copiá `.env.example` a `.env`, completá tu `ARCA_CUIT` y ejecutá:

   ```bash
   pnpm arca:emitir-prueba
   ```
