"use client";

import type {
  ApiKeySummary,
  WebhookConfig,
  WebhookDeliveryRecord,
} from "@facturai/db";
import {
  Check,
  Copy,
  KeyRound,
  Plus,
  Send,
  Trash2,
  Webhook,
  Workflow,
} from "lucide-react";
import { useEffect, useState } from "react";

interface IntegrationsData {
  webhook: WebhookConfig;
  apiKeys: ApiKeySummary[];
  deliveries: WebhookDeliveryRecord[];
}

const N8N_TEMPLATES = [
  {
    file: "n8n/workflows/01-post-emision-pdf-sheets.json",
    title: "01 · Post-emisión (PDF + Drive / Sheets / Gmail)",
    desc: "Escucha el webhook comprobante.emitido, descarga el PDF con QR usando tu API key y arma los campos para archivar y avisar al cliente.",
  },
  {
    file: "n8n/workflows/02-mercadopago-a-borrador.json",
    title: "02 · Cobro Mercado Pago → Borrador ARCA",
    desc: "Recibe un cobro aprobado de Mercado Pago y llama a POST /api/integrations/borradores para dejar la factura lista para confirmar.",
  },
  {
    file: "n8n/workflows/03-alerta-tope-monotributo.json",
    title: "03 · Alerta semanal de tope Monotributo",
    desc: "Cron cada lunes a las 9 hs (AR): consulta GET /api/integrations/resumen y alerta si superaste el 80% de tu categoría.",
  },
];

function formatTime(iso: string | null): string {
  if (!iso) return "Sin uso aún";
  const d = new Date(iso);
  return d.toLocaleString("es-AR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function IntegrationsPanel() {
  const [data, setData] = useState<IntegrationsData | null>(null);
  const [loading, setLoading] = useState(true);

  // API Keys state
  const [keyName, setKeyName] = useState("");
  const [creatingKey, setCreatingKey] = useState(false);
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState(false);
  const [keyError, setKeyError] = useState<string | null>(null);

  // Webhook state
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");
  const [savingWebhook, setSavingWebhook] = useState(false);
  const [testingWebhook, setTestingWebhook] = useState(false);
  const [webhookMsg, setWebhookMsg] = useState<string | null>(null);
  const [webhookError, setWebhookError] = useState<string | null>(null);

  async function loadConfig() {
    setLoading(true);
    try {
      const res = await fetch("/api/integrations/config", { cache: "no-store" });
      if (res.ok) {
        const json = (await res.json()) as IntegrationsData;
        setData(json);
        setWebhookUrl(json.webhook.webhookUrl ?? "");
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadConfig();
  }, []);

  async function handleCreateKey(e: React.FormEvent) {
    e.preventDefault();
    setKeyError(null);
    setNewlyCreatedKey(null);
    setCreatingKey(true);
    try {
      const res = await fetch("/api/integrations/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nombre: keyName }),
      });
      const json = await res.json();
      if (!res.ok) {
        setKeyError(json.error || "No se pudo crear la API key.");
        return;
      }
      setNewlyCreatedKey(json.apiKey.rawKey as string);
      setKeyName("");
      await loadConfig();
    } finally {
      setCreatingKey(false);
    }
  }

  async function handleRevokeKey(id: string) {
    const res = await fetch(`/api/integrations/api-keys/${id}`, { method: "DELETE" });
    if (res.ok) {
      await loadConfig();
    }
  }

  async function handleSaveWebhook(e: React.FormEvent) {
    e.preventDefault();
    setWebhookError(null);
    setWebhookMsg(null);
    setSavingWebhook(true);
    try {
      const payload: { webhookUrl: string | null; webhookSecret?: string | null } = {
        webhookUrl: webhookUrl.trim() || null,
      };
      if (webhookSecret.trim()) {
        payload.webhookSecret = webhookSecret.trim();
      }
      const res = await fetch("/api/integrations/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok) {
        setWebhookError(json.error || "No se pudo guardar el webhook.");
        return;
      }
      setWebhookSecret("");
      setWebhookMsg(
        json.webhook.webhookUrl
          ? "Webhook guardado. Se disparará automáticamente en cada comprobante emitido."
          : "Webhook desactivado.",
      );
      await loadConfig();
    } finally {
      setSavingWebhook(false);
    }
  }

  async function handleTestWebhook() {
    setWebhookError(null);
    setWebhookMsg(null);
    setTestingWebhook(true);
    try {
      const res = await fetch("/api/integrations/webhook-test", { method: "POST" });
      const json = await res.json();
      if (!res.ok) {
        setWebhookError(json.error || "No se pudo enviar la prueba.");
        return;
      }
      const del = json.delivery as WebhookDeliveryRecord;
      setWebhookMsg(
        del.ok
          ? `Prueba entregada correctamente (HTTP ${del.statusCode}).`
          : `Falló la entrega (${del.error ?? `HTTP ${del.statusCode}`}).`,
      );
      await loadConfig();
    } finally {
      setTestingWebhook(false);
    }
  }

  return (
    <section className="page-section" aria-label="Automatizaciones e integración con n8n">
      {/* 1. API KEYS */}
      <div className="panel">
        <div className="fiscal-banner">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <KeyRound size={14} />
            API Keys para n8n (Header Authorization: Bearer)
          </span>
          <span className="mono">{data?.apiKeys.length ?? 0} activas</span>
        </div>

        <form onSubmit={handleCreateKey} style={{ padding: 18 }}>
          <div style={{ display: "flex", gap: 10, alignItems: "flex-end", flexWrap: "wrap" }}>
            <div className="field" style={{ flex: 1, minWidth: 220 }}>
              <label htmlFor="api-key-name">Nombre de la clave</label>
              <input
                id="api-key-name"
                required
                value={keyName}
                onChange={(e) => setKeyName(e.target.value)}
                placeholder="Ej.: n8n producción"
              />
            </div>
            <button
              id="create-api-key-btn"
              type="submit"
              className="btn btn-primary"
              disabled={creatingKey || keyName.trim().length < 2}
              style={{ height: 38 }}
            >
              <Plus size={15} />
              {creatingKey ? "Generando..." : "Generar API Key"}
            </button>
          </div>

          {keyError && (
            <div className="error-text" style={{ marginTop: 8 }}>
              {keyError}
            </div>
          )}

          {newlyCreatedKey && (
            <div className="secret-callout" role="status">
              <div>
                <strong>Copiá esta API Key ahora (no se volverá a mostrar):</strong>
                <code id="created-api-key-value" className="mono">
                  {newlyCreatedKey}
                </code>
              </div>
              <button
                type="button"
                className="btn btn-secondary"
                style={{ padding: "6px 10px", fontSize: 12 }}
                onClick={() => {
                  void navigator.clipboard?.writeText(newlyCreatedKey);
                  setCopiedKey(true);
                  setTimeout(() => setCopiedKey(false), 2000);
                }}
              >
                {copiedKey ? <Check size={13} /> : <Copy size={13} />}
                {copiedKey ? "Copiada" : "Copiar"}
              </button>
            </div>
          )}
        </form>

        {!loading && data && data.apiKeys.length > 0 && (
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Nombre</th>
                <th>Prefijo</th>
                <th>Último uso</th>
                <th style={{ textAlign: "right" }}>Acción</th>
              </tr>
            </thead>
            <tbody>
              {data.apiKeys.map((k) => (
                <tr key={k.id}>
                  <td>
                    <strong>{k.nombre}</strong>
                  </td>
                  <td className="mono">{k.keyPrefix}</td>
                  <td style={{ color: "var(--ink-secondary)", fontSize: 12.5 }}>
                    {formatTime(k.lastUsedAt)}
                  </td>
                  <td style={{ textAlign: "right" }}>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      style={{ padding: "5px 9px", fontSize: 12, color: "var(--status-err)" }}
                      onClick={() => void handleRevokeKey(k.id)}
                    >
                      <Trash2 size={13} />
                      Revocar
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* 2. WEBHOOK SALIENTE (comprobante.emitido) */}
      <div className="panel">
        <div className="fiscal-banner">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Webhook size={14} />
            Webhook saliente hacia n8n (evento comprobante.emitido)
          </span>
          <span className="mono">
            {data?.webhook.webhookUrl ? "Activo" : "Sin configurar"}
          </span>
        </div>

        <form onSubmit={handleSaveWebhook} className="form-grid">
          <div className="field">
            <label htmlFor="webhook-url-input">URL del Webhook en n8n</label>
            <input
              id="webhook-url-input"
              className="mono"
              value={webhookUrl}
              onChange={(e) => setWebhookUrl(e.target.value)}
              placeholder="http://n8n:5678/webhook/facturai-emitido"
            />
          </div>

          <div className="field">
            <label htmlFor="webhook-secret-input">
              Secreto HMAC-SHA256 {data?.webhook.hasSecret ? "(ya configurado)" : "(opcional)"}
            </label>
            <input
              id="webhook-secret-input"
              type="password"
              value={webhookSecret}
              onChange={(e) => setWebhookSecret(e.target.value)}
              placeholder={
                data?.webhook.hasSecret
                  ? "Dejá vacío para mantener el secreto actual"
                  : "Se envía en X-FacturAI-Signature"
              }
            />
          </div>

          <div
            style={{
              gridColumn: "1 / -1",
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              gap: 12,
              flexWrap: "wrap",
            }}
          >
            <span
              style={{
                fontSize: 12.5,
                color: webhookError ? "var(--status-err)" : "var(--status-ok)",
                fontWeight: 550,
              }}
            >
              {webhookError ?? webhookMsg ?? ""}
            </span>
            <div className="btn-group">
              <button
                id="test-webhook-btn"
                type="button"
                className="btn btn-secondary"
                disabled={testingWebhook || !data?.webhook.webhookUrl}
                onClick={() => void handleTestWebhook()}
              >
                <Send size={14} />
                {testingWebhook ? "Enviando..." : "Probar webhook"}
              </button>
              <button
                id="save-webhook-btn"
                type="submit"
                className="btn btn-primary"
                disabled={savingWebhook}
              >
                {savingWebhook ? "Guardando..." : "Guardar webhook"}
              </button>
            </div>
          </div>
        </form>

        {data && data.deliveries.length > 0 && (
          <table className="ledger-table">
            <thead>
              <tr>
                <th>Evento</th>
                <th>Destino</th>
                <th>Resultado</th>
                <th>Fecha</th>
              </tr>
            </thead>
            <tbody>
              {data.deliveries.map((d) => (
                <tr key={d.id}>
                  <td className="mono">{d.event}</td>
                  <td
                    className="mono"
                    style={{ fontSize: 12, color: "var(--ink-secondary)", maxWidth: 280, overflow: "hidden", textOverflow: "ellipsis" }}
                  >
                    {d.targetUrl}
                  </td>
                  <td>
                    <span className="status-pill" data-status={d.ok ? "emitido" : "rechazado"}>
                      {d.ok ? `HTTP ${d.statusCode}` : d.error ?? `HTTP ${d.statusCode}`}
                    </span>
                  </td>
                  <td style={{ fontSize: 12.5, color: "var(--ink-secondary)" }}>
                    {formatTime(d.createdAt)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* 3. TEMPLATES N8N + REFERENCIA ENDPOINTS */}
      <div className="panel">
        <div className="fiscal-banner">
          <span style={{ display: "inline-flex", alignItems: "center", gap: 7 }}>
            <Workflow size={14} />
            Workflows listos para importar en n8n (puerto 5678 en Docker Compose)
          </span>
          <span className="mono">http://app:3000</span>
        </div>

        <div className="n8n-templates">
          {N8N_TEMPLATES.map((tpl) => (
            <div key={tpl.file} className="n8n-template-card">
              <strong>{tpl.title}</strong>
              <p>{tpl.desc}</p>
              <code className="mono">{tpl.file}</code>
            </div>
          ))}
        </div>

        <ol className="step-list" style={{ borderTop: "1px solid var(--border-hairline)" }}>
          <li>
            <strong>Levantar todo junto:</strong> corré <code>docker compose up -d --build</code> y
            abrí n8n en <code>http://localhost:5678</code>. Desde n8n llamá a FacturAI por la red
            interna usando <code>http://app:3000</code>.
          </li>
          <li>
            <strong>Endpoints disponibles con Bearer API Key:</strong>{" "}
            <code>POST /api/integrations/borradores</code> (crear borrador validado RG 5616),{" "}
            <code>GET /api/integrations/resumen</code> (tope Monotributo),{" "}
            <code>POST /api/comprobantes/:id/confirmar</code> y{" "}
            <code>GET /api/comprobantes/:id/pdf</code>.
          </li>
        </ol>
      </div>
    </section>
  );
}
