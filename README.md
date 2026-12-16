# FacturAI

Asistente conversacional de facturación electrónica para **ARCA (ex-AFIP)** escrito 100% en **TypeScript**, disponible por **chat web** y **WhatsApp (Meta Cloud API)**.

## Estructura del monorepo

```text
facturai/
├── apps/
│   └── web/          # Next.js (App Router): auth multi-tenant, chat, simulador/webhook WhatsApp, vista previa fiscal, PDF y diagnóstico ARCA
└── packages/
    ├── arca/         # Cliente SOAP propio para ARCA: WSAA (CMS/PKCS#7), WSFEv1, Padrón A5, QR y generador de CSR
    ├── invoicing/    # Reglas determinísticas (A/B/C/M, RG 5616, IVA) y emisión idempotente
    ├── db/           # PostgreSQL + Drizzle ORM, sesiones HttpOnly (scrypt), repositorio multi-tenant y migraciones
    ├── agent/        # Agente Vercel AI SDK (Gemini / OpenAI / Claude / Meta Llama + demo local) con tools de solo lectura/borrador
    ├── whatsapp/     # Integración oficial Meta WhatsApp Cloud API (HMAC-SHA256, botones interactivos y envío de PDF)
    └── pdf/          # Generador de PDF A4 fiscal con código QR oficial ARCA (RG 4892)
```

## Decisiones técnicas destacadas

- **El agente nunca puede emitir**: no existe una tool de emisión. Tanto en la web como en WhatsApp, la IA solo consulta datos y crea borradores validados; la llamada a ARCA ocurre únicamente cuando el usuario presiona **Confirmar y emitir** (`POST /api/comprobantes/:id/confirmar` o botón interactivo `confirm:<id>` del webhook de WhatsApp).
- **WhatsApp Cloud API oficial de Meta**: webhook en `/api/webhooks/whatsapp` con verificación `hub.challenge`, firma `X-Hub-Signature-256` (`timingSafeEqual`), normalización de teléfonos argentinos (`549`), botones interactivos y envío del PDF con QR por Meta Media API. Incluye simulador interactivo en la web.
- **Aislamiento multi-tenant sobre PostgreSQL + Drizzle**: autenticación propia con hashing `scrypt` + sesiones opacas `HttpOnly` (SHA-256 en DB). Todas las consultas y operaciones filtran estrictamente por `emisorId`.
- **PostgreSQL sin fricción**: conectá cualquier PostgreSQL vía `DATABASE_URL` (incluido `docker-compose.yml` con Postgres 16) o corré en desarrollo/tests sin configuración gracias al driver embebido `@electric-sql/pglite` compartiendo el mismo esquema SQL.
- **Sin intermediarios con ARCA**: cliente SOAP propio en TypeScript, firma CMS/PKCS#7 en JS puro (`node-forge`), compatibilidad TLS en Node 22 (`ciphers: "DEFAULT:!DH"`), validación RG 5616 (`CondicionIVAReceptorId`) e idempotencia persistida en DB (`FECompConsultar`).
- **Proveedor LLM intercambiable**: configurá `GOOGLE_GENERATIVE_AI_API_KEY`, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY` o `GROQ_API_KEY` (Meta Llama), o probalo sin API key con el motor demo local.

## Inicio rápido

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm dev
```

Al abrir la app podés ingresar en un clic con la cuenta demo (`demo@facturai.ar` / `demo1234`) o registrar tu propia cuenta con tu CUIT.

### Despliegue con Docker + n8n (VPS, Coolify, Dokploy, Railway, Render o Fly.io)

Levantá **FacturAI + PostgreSQL 16 + n8n** con un solo comando:

```bash
docker compose up -d --build
```

- FacturAI corre en `http://localhost:3000` (healthcheck en `GET /api/health`) y **n8n** en `http://localhost:5678`.
- Desde n8n llamá a FacturAI por la red interna en `http://app:3000` usando una **API Key Bearer** creada en la pestaña **Automatizaciones** (`POST /api/integrations/borradores`, `GET /api/integrations/resumen`, `GET /api/comprobantes/:id/pdf`).
- En `n8n/workflows/` tenés 3 templates listos para importar (post-emisión con PDF, cobro de Mercado Pago → borrador, y alerta semanal del tope del Monotributo).
- Si desplegás en **Railway**, **Render**, **Fly.io** o **Coolify**, apuntá directamente al `Dockerfile` de la raíz, agregá un servicio PostgreSQL (`DATABASE_URL`) y opcionalmente cargá `ARCA_CERT_PEM_BASE64` y `ARCA_KEY_PEM_BASE64` como secretos.
- Para levantar **solo** PostgreSQL 16 durante el desarrollo local:

```bash
docker compose up -d postgres
# Agregá DATABASE_URL=postgresql://facturai:facturai_dev_password@localhost:5432/facturai en .env
pnpm --filter @facturai/db db:push
```

### Verificar conectividad en vivo con ARCA (sin certificado)

```bash
pnpm arca:estado
```

### Emitir una Factura C real en homologación

1. Generá tu clave privada y el pedido CSR en un comando (sin depender de `openssl`):

   ```bash
   pnpm arca:generar-csr -- --cuit 20123456789
   ```

2. Entrá con tu clave fiscal a **WSASS – Autogestión Certificados Homologación** en ARCA, pegá el contenido de `certs/pedido.csr`, descargá el certificado y guardalo como `certs/homologacion.crt`.
3. En WSASS, autorizá ese certificado para los servicios `wsfe` y `ws_sr_constancia_inscripcion`.
4. Copiá `.env.example` a `.env`, completá tu `ARCA_CUIT` y ejecutá:

   ```bash
   pnpm arca:emitir-prueba
   ```
