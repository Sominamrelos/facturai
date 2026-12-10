"use client";

import type { WhatsAppOutboundMessage } from "@facturai/whatsapp";
import { ArrowUp, Check, FileDown, Phone, ShieldCheck } from "lucide-react";
import { useEffect, useRef, useState } from "react";

interface SimMessage {
  id: string;
  direction: "in" | "out";
  text?: string;
  outbound?: WhatsAppOutboundMessage;
  consumed?: boolean;
}

interface WhatsAppPanelProps {
  currentPhone?: string;
  whatsappConfigured: boolean;
  onWorkspaceChanged: () => Promise<void>;
}

const WA_QUICK_EXAMPLES = [
  "Facturale a Juan Pérez 85.000 por consultoría de noviembre",
  "¿Cuánto facturé este mes?",
  "Anulá la factura 124",
];

function renderWaText(text: string) {
  const tokens = text.split(/(\*[^*\n]+\*)/g);
  return tokens.map((tok, idx) =>
    tok.startsWith("*") && tok.endsWith("*") && tok.length > 2 ? (
      <strong key={idx}>{tok.slice(1, -1)}</strong>
    ) : (
      <span key={idx}>{tok}</span>
    ),
  );
}

export function WhatsAppPanel({
  currentPhone,
  whatsappConfigured,
  onWorkspaceChanged,
}: WhatsAppPanelProps) {
  const [phoneInput, setPhoneInput] = useState(currentPhone ?? "");
  const [savingPhone, setSavingPhone] = useState(false);
  const [phoneStatus, setPhoneStatus] = useState<string | null>(null);
  const [phoneError, setPhoneError] = useState<string | null>(null);

  const [simInput, setSimInput] = useState("");
  const [simBusy, setSimBusy] = useState(false);
  const streamEndRef = useRef<HTMLDivElement>(null);
  const [simThread, setSimThread] = useState<SimMessage[]>([
    {
      id: "welcome",
      direction: "out",
      outbound: {
        kind: "text",
        to: currentPhone ?? "5491155550101",
        body: "Hola 👋 Este simulador ejecuta el webhook oficial de Meta WhatsApp Cloud API sobre tu base PostgreSQL.\n\nProbá enviarme una frase como: \"Facturale a Juan Pérez 85.000 por consultoría de noviembre\".",
      },
    },
  ]);

  useEffect(() => {
    streamEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [simThread]);

  async function handleSavePhone(e: React.FormEvent) {
    e.preventDefault();
    setPhoneError(null);
    setPhoneStatus(null);
    setSavingPhone(true);
    try {
      const res = await fetch("/api/whatsapp/vincular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: phoneInput.trim() || null }),
      });
      const data = await res.json();
      if (!res.ok) {
        setPhoneError(data.error || "No se pudo guardar el número.");
        return;
      }
      setPhoneInput(data.whatsappPhone ?? "");
      setPhoneStatus(
        data.whatsappPhone
          ? `Vinculado como +${data.whatsappPhone}`
          : "Número desvinculado.",
      );
      await onWorkspaceChanged();
    } finally {
      setSavingPhone(false);
    }
  }

  async function sendSimulatedText(textOverride?: string) {
    const text = (textOverride ?? simInput).trim();
    if (!text || simBusy) return;

    if (!textOverride) setSimInput("");
    setSimBusy(true);
    setSimThread((prev) => [...prev, { id: `in-${Date.now()}`, direction: "in", text }]);

    try {
      const res = await fetch("/api/whatsapp/simular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "text", text }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Error simulando mensaje.");
      }

      const outboundList = (data.outbound ?? []) as WhatsAppOutboundMessage[];
      setSimThread((prev) => [
        ...prev,
        ...outboundList.map((out, idx) => ({
          id: `out-${Date.now()}-${idx}`,
          direction: "out" as const,
          outbound: out,
        })),
      ]);
      await onWorkspaceChanged();
    } catch (err) {
      setSimThread((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          direction: "out",
          outbound: {
            kind: "text",
            to: phoneInput || "5491155550101",
            body: err instanceof Error ? err.message : "Error inesperado.",
          },
        },
      ]);
    } finally {
      setSimBusy(false);
    }
  }

  async function tapSimulatedButton(msgId: string, buttonId: string, buttonTitle: string) {
    if (simBusy) return;
    setSimBusy(true);
    setSimThread((prev) => [
      ...prev.map((m) => (m.id === msgId ? { ...m, consumed: true } : m)),
      { id: `tap-${Date.now()}`, direction: "in", text: buttonTitle },
    ]);

    try {
      const res = await fetch("/api/whatsapp/simular", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "button_reply", buttonId, buttonTitle }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.error || "Error procesando botón.");
      }

      const outboundList = (data.outbound ?? []) as WhatsAppOutboundMessage[];
      setSimThread((prev) => [
        ...prev,
        ...outboundList.map((out, idx) => ({
          id: `out-btn-${Date.now()}-${idx}`,
          direction: "out" as const,
          outbound: out,
        })),
      ]);
      await onWorkspaceChanged();
    } finally {
      setSimBusy(false);
    }
  }

  return (
    <section className="page-section" aria-label="Canal de WhatsApp (Meta Cloud API)">
      <div className="wa-grid">
        <div className="wa-col">
          <div className="panel">
            <div className="fiscal-banner">
              <span>Número vinculado a tu perfil fiscal</span>
              <span className="mono">
                {whatsappConfigured ? "Meta API activa" : "Modo simulador local"}
              </span>
            </div>

            <form onSubmit={handleSavePhone} style={{ padding: 18 }}>
              <div className="field">
                <label htmlFor="wa-phone-input">Tu WhatsApp (Argentina se normaliza a 549...)</label>
                <div style={{ display: "flex", gap: 8 }}>
                  <input
                    id="wa-phone-input"
                    className="mono"
                    style={{ flex: 1 }}
                    value={phoneInput}
                    onChange={(e) => setPhoneInput(e.target.value)}
                    placeholder="+54 9 11 5555-0101"
                  />
                  <button
                    id="wa-save-phone-btn"
                    type="submit"
                    className="btn btn-primary"
                    disabled={savingPhone}
                  >
                    <Phone size={14} />
                    {savingPhone ? "Guardando..." : "Guardar"}
                  </button>
                </div>
              </div>
              {phoneStatus && (
                <div style={{ marginTop: 8, fontSize: 12.5, color: "var(--status-ok)", fontWeight: 550 }}>
                  <Check size={13} style={{ verticalAlign: "middle", marginRight: 4 }} />
                  {phoneStatus}
                </div>
              )}
              {phoneError && <div className="error-text" style={{ marginTop: 8 }}>{phoneError}</div>}
            </form>
          </div>

          <div className="panel">
            <div className="fiscal-banner">
              <span>Conexión oficial con Meta WhatsApp Cloud API</span>
            </div>
            <ol className="step-list">
              <li>
                <strong>Webhook URL:</strong> en Meta for Developers → <em>WhatsApp → Configuración</em>,
                apuntá el webhook a <code>/api/webhooks/whatsapp</code> y suscribite al campo{" "}
                <code>messages</code>.
              </li>
              <li>
                <strong>Variables en <code>.env</code>:</strong> definí{" "}
                <code>WHATSAPP_VERIFY_TOKEN</code>, <code>WHATSAPP_APP_SECRET</code> (firma{" "}
                <code>X-Hub-Signature-256</code>), <code>WHATSAPP_ACCESS_TOKEN</code> y{" "}
                <code>WHATSAPP_PHONE_NUMBER_ID</code>.
              </li>
              <li>
                <strong>Misma garantía de seguridad:</strong> cuando tocás el botón interactivo{" "}
                <em>Confirmar y emitir</em>, el webhook ejecuta <code>confirmarYEmitir</code> directo
                sin pasar por la IA y te responde con el PDF oficial con QR.
              </li>
            </ol>
          </div>
        </div>

        <div className="wa-phone-shell" aria-label="Simulador interactivo de WhatsApp">
          <div className="wa-phone-header">
            <div className="wa-avatar">FA</div>
            <div>
              <strong>FacturAI · WhatsApp Bot</strong>
              <span>Meta Cloud API · Botones interactivos</span>
            </div>
          </div>

          <div className="wa-phone-stream">
            {simThread.map((m) => {
              if (m.direction === "in") {
                return (
                  <div key={m.id} className="wa-bubble-row" data-dir="in">
                    <div className="wa-bubble">{m.text}</div>
                  </div>
                );
              }

              const out = m.outbound;
              if (!out) return null;

              if (out.kind === "text") {
                return (
                  <div key={m.id} className="wa-bubble-row" data-dir="out">
                    <div className="wa-bubble">{renderWaText(out.body)}</div>
                  </div>
                );
              }

              if (out.kind === "interactive_buttons") {
                return (
                  <div key={m.id} className="wa-bubble-row" data-dir="out">
                    <div className="wa-bubble wa-interactive">
                      {out.header && <div className="wa-int-header">{out.header}</div>}
                      <div className="wa-int-body">{renderWaText(out.body)}</div>
                      {out.footer && (
                        <div className="wa-int-footer">
                          <ShieldCheck size={12} />
                          {out.footer}
                        </div>
                      )}
                      <div className="wa-int-buttons">
                        {out.buttons.map((b) => (
                          <button
                            id={`wa-btn-${b.id}`}
                            key={b.id}
                            type="button"
                            className="wa-reply-btn"
                            data-primary={b.id.startsWith("confirm:")}
                            disabled={simBusy || m.consumed}
                            onClick={() => void tapSimulatedButton(m.id, b.id, b.title)}
                          >
                            {b.title}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                );
              }

              return (
                <div key={m.id} className="wa-bubble-row" data-dir="out">
                  <div className="wa-bubble wa-doc-card">
                    <div className="wa-doc-head">
                      <FileDown size={18} />
                      <div>
                        <strong className="mono">{out.filename}</strong>
                        <span>{Math.round(out.pdfBytesLength / 1024)} KB · PDF ARCA con QR</span>
                      </div>
                    </div>
                    <div className="wa-doc-caption">{out.caption}</div>
                    {out.comprobanteId && (
                      <a
                        href={`/api/comprobantes/${out.comprobanteId}/pdf`}
                        target="_blank"
                        rel="noreferrer"
                        className="btn btn-primary"
                        style={{ marginTop: 8, width: "100%", padding: "6px 10px", fontSize: 12 }}
                      >
                        <FileDown size={13} />
                        Abrir PDF generado
                      </a>
                    )}
                  </div>
                </div>
              );
            })}
            <div ref={streamEndRef} />
          </div>

          <div className="wa-quick-row">
            {WA_QUICK_EXAMPLES.map((ex, idx) => (
              <button
                id={`wa-quick-${idx}`}
                key={ex}
                type="button"
                className="wa-quick-chip"
                disabled={simBusy}
                onClick={() => void sendSimulatedText(ex)}
              >
                {ex}
              </button>
            ))}
          </div>

          <form
            className="wa-composer"
            onSubmit={(e) => {
              e.preventDefault();
              void sendSimulatedText();
            }}
          >
            <input
              id="wa-sim-input"
              value={simInput}
              onChange={(e) => setSimInput(e.target.value)}
              placeholder="Escribí como en WhatsApp..."
            />
            <button
              id="wa-sim-send"
              type="submit"
              className="send-btn"
              disabled={!simInput.trim() || simBusy}
            >
              <ArrowUp size={15} />
            </button>
          </form>
        </div>
      </div>
    </section>
  );
}
