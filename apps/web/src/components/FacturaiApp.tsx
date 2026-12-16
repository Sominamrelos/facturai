"use client";

import type {
  ClienteRecord,
  ComprobanteRecord,
  EmisorProfile,
  ResumenFacturacion,
  ToolEvent,
} from "@facturai/agent";
import {
  Activity,
  ArrowUp,
  FileDown,
  FileText,
  LogOut,
  MessageSquare,
  Plus,
  RefreshCw,
  RotateCcw,
  Smartphone,
  Users,
  Workflow,
  Wrench,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ComprobanteSheet } from "./ComprobanteSheet";
import { IntegrationsPanel } from "./IntegrationsPanel";
import { WhatsAppPanel } from "./WhatsAppPanel";

type TabId = "chat" | "whatsapp" | "automatizaciones" | "comprobantes" | "clientes" | "arca";

interface RuntimeInfo {
  arcaMode: "arca-homologacion" | "arca-produccion" | "sandbox-demo";
  llmConfigured: boolean;
  llmProvider: string;
  dbDriver: "postgres" | "pglite";
  whatsappConfigured: boolean;
}

interface WorkspaceData {
  user: {
    id: string;
    email: string;
    nombre: string;
    plan: string;
  };
  emisor: EmisorProfile;
  clientes: ClienteRecord[];
  comprobantes: ComprobanteRecord[];
  resumen: ResumenFacturacion;
  runtime: RuntimeInfo;
}

interface ChatItem {
  id: string;
  role: "user" | "assistant";
  content: string;
  draftId?: string;
  toolEvents?: ToolEvent[];
}

interface ArcaHealthResponse {
  ok: boolean;
  env: "homologacion" | "produccion";
  latencyMs: number;
  checkedAt: string;
  wsfev1?: { appServer: string; dbServer: string; authServer: string };
  padronA5?: { appServer: string; dbServer: string; authServer: string };
  error?: string;
}

const STARTER_PROMPTS = [
  {
    label: "Factura C rápida",
    text: "Facturale a Juan Pérez 85.000 por consultoría de noviembre",
  },
  {
    label: "Desambiguación de agenda",
    text: "Facturale a Juan 50 lucas por diseño de landing",
  },
  {
    label: "Control de monotributo",
    text: "¿Cuánto facturé este mes y cómo vengo con el tope?",
  },
  {
    label: "Nota de crédito",
    text: "Anulá la factura 124",
  },
];

const IVA_LABELS: Record<number, string> = {
  1: "Responsable Inscripto",
  4: "Sujeto Exento",
  5: "Consumidor Final",
  6: "Monotributo",
  13: "Monotributista Social",
};

function formatDate(raw: string): string {
  const d = raw.replace(/[^0-9]/g, "");
  if (d.length === 8) return `${d.slice(6, 8)}/${d.slice(4, 6)}/${d.slice(0, 4)}`;
  return raw;
}

function formatMoney(amount: number, moneda = "PES"): string {
  const prefix = moneda === "DOL" ? "USD " : "$";
  return `${prefix}${amount.toLocaleString("es-AR", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`;
}

function formatCuitStr(cuit: string): string {
  return cuit.length === 11
    ? `${cuit.slice(0, 2)}-${cuit.slice(2, 10)}-${cuit.slice(10)}`
    : cuit;
}

function pad(n: number, len: number): string {
  return String(n).padStart(len, "0");
}

function renderMessageText(text: string) {
  const tokens = text.split(/(\*\*[^*]+\*\*|\*[^*]+\*)/g);
  return tokens.map((tok, i) => {
    if (tok.startsWith("**") && tok.endsWith("**") && tok.length > 4) {
      return <strong key={i}>{tok.slice(2, -2)}</strong>;
    }
    if (tok.startsWith("*") && tok.endsWith("*") && tok.length > 2) {
      return <em key={i}>{tok.slice(1, -1)}</em>;
    }
    return <span key={i}>{tok}</span>;
  });
}

async function safeParseJson(res: Response): Promise<Record<string, unknown>> {
  const ct = res.headers.get("content-type") ?? "";
  if (ct.includes("application/json")) {
    return (await res.json()) as Record<string, unknown>;
  }
  return { error: `El servidor respondió HTTP ${res.status}.` };
}

export function FacturaiApp({ initialData }: { initialData: WorkspaceData }) {
  const [tab, setTab] = useState<TabId>("whatsapp");
  const [workspace, setWorkspace] = useState<WorkspaceData>(initialData);
  const [messages, setMessages] = useState<ChatItem[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [busyDraftId, setBusyDraftId] = useState<string | null>(null);
  const [ledgerFilter, setLedgerFilter] = useState<"todos" | "emitido" | "borrador">("todos");

  // Estado formulario nuevo cliente
  const [showNewClient, setShowNewClient] = useState(false);
  const [cliNombre, setCliNombre] = useState("");
  const [cliDocTipo, setCliDocTipo] = useState<number>(80);
  const [cliDocNro, setCliDocNro] = useState("");
  const [cliCondIva, setCliCondIva] = useState<number>(6);
  const [cliEmail, setCliEmail] = useState("");
  const [cliError, setCliError] = useState<string | null>(null);
  const [savingClient, setSavingClient] = useState(false);

  // Estado salud ARCA en vivo
  const [arcaHealth, setArcaHealth] = useState<ArcaHealthResponse | null>(null);
  const [checkingArca, setCheckingArca] = useState(false);
  const [arcaEnvCheck, setArcaEnvCheck] = useState<"homologacion" | "produccion">("homologacion");

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, sending]);

  async function refreshWorkspace() {
    const res = await fetch("/api/workspace", { cache: "no-store" });
    if (res.ok) {
      const data = (await res.json()) as WorkspaceData;
      setWorkspace(data);
    }
  }

  async function sendMessage(textOverride?: string) {
    const content = (textOverride ?? input).trim();
    if (!content || sending) return;

    const userMsg: ChatItem = {
      id: `u-${Date.now()}`,
      role: "user",
      content,
    };

    const nextThread = [...messages, userMsg];
    setMessages(nextThread);
    if (!textOverride) setInput("");
    setSending(true);
    setTab("chat");

    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextThread.map((m) => ({ role: m.role, content: m.content })),
        }),
      });
      const data = await safeParseJson(res);
      if (!res.ok) {
        throw new Error(String(data.error || "No se pudo procesar el mensaje."));
      }

      const draftCreated = data.draftCreated as ComprobanteRecord | undefined;
      if (draftCreated) {
        setWorkspace((prev) => ({
          ...prev,
          comprobantes: [
            draftCreated,
            ...prev.comprobantes.filter((c) => c.id !== draftCreated.id),
          ],
        }));
      }

      const assistantMsg: ChatItem = {
        id: `a-${Date.now()}`,
        role: "assistant",
        content: String(data.reply ?? ""),
        draftId: draftCreated?.id,
        toolEvents: data.toolEvents as ToolEvent[] | undefined,
      };
      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-${Date.now()}`,
          role: "assistant",
          content: err instanceof Error ? err.message : "Ocurrió un error inesperado.",
        },
      ]);
    } finally {
      setSending(false);
    }
  }

  async function handleConfirmDraft(id: string) {
    setBusyDraftId(id);
    try {
      const res = await fetch(`/api/comprobantes/${id}/confirmar`, { method: "POST" });
      const data = await safeParseJson(res);
      if (!res.ok) {
        throw new Error(String(data.error || "ARCA rechazó el comprobante."));
      }
      await refreshWorkspace();
      const cmp = data.comprobante as ComprobanteRecord;
      setMessages((prev) => [
        ...prev,
        {
          id: `ok-${Date.now()}`,
          role: "assistant",
          content: `Comprobante ${cmp.letra} ${pad(cmp.ptoVta, 4)}-${pad(cmp.cbteNro ?? 0, 8)} autorizado con CAE ${cmp.cae}. Ya podés descargar el PDF con el código QR oficial.`,
        },
      ]);
    } catch (err) {
      setMessages((prev) => [
        ...prev,
        {
          id: `err-emit-${Date.now()}`,
          role: "assistant",
          content: `No se pudo emitir el comprobante: ${err instanceof Error ? err.message : "Error desconocido"}`,
        },
      ]);
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleCancelDraft(id: string) {
    setBusyDraftId(id);
    try {
      const res = await fetch(`/api/comprobantes/${id}/cancelar`, { method: "POST" });
      if (res.ok) {
        await refreshWorkspace();
      }
    } finally {
      setBusyDraftId(null);
    }
  }

  async function handleCreateClient(e: React.FormEvent) {
    e.preventDefault();
    setCliError(null);
    setSavingClient(true);
    try {
      const res = await fetch("/api/clientes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          nombre: cliNombre,
          docTipo: cliDocTipo,
          docNro: cliDocNro || "0",
          condicionIvaId: cliCondIva,
          email: cliEmail,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        setCliError(data.error || "No se pudo guardar el cliente.");
        return;
      }
      setCliNombre("");
      setCliDocNro("");
      setCliEmail("");
      setShowNewClient(false);
      await refreshWorkspace();
    } finally {
      setSavingClient(false);
    }
  }

  async function checkArcaHealth(targetEnv: "homologacion" | "produccion" = arcaEnvCheck) {
    setCheckingArca(true);
    setArcaEnvCheck(targetEnv);
    try {
      const res = await fetch(`/api/arca/estado?env=${targetEnv}`, { cache: "no-store" });
      const data = (await res.json()) as ArcaHealthResponse;
      setArcaHealth(data);
    } finally {
      setCheckingArca(false);
    }
  }

  const comprobanteMap = new Map(workspace.comprobantes.map((c) => [c.id, c]));
  const emitidosCount = workspace.comprobantes.filter((c) => c.estado === "emitido").length;
  const pctTope = workspace.resumen.porcentajeTopeMonotributo ?? 0;

  const filteredLedger = workspace.comprobantes.filter((c) =>
    ledgerFilter === "todos" ? true : c.estado === ledgerFilter,
  );

  const envLabel =
    workspace.runtime.arcaMode === "arca-produccion"
      ? "ARCA Producción"
      : workspace.runtime.arcaMode === "arca-homologacion"
        ? "ARCA Homologación"
        : "Sandbox Homologación";

  const pageMeta: Record<TabId, { title: string; subtitle: string }> = {
    chat: {
      title: "Facturar por chat",
      subtitle: "Escribí en lenguaje natural. Siempre revisás y confirmás antes de emitir en ARCA.",
    },
    whatsapp: {
      title: "WhatsApp (Meta Cloud API)",
      subtitle:
        "Facturá desde WhatsApp con botones interactivos de confirmación (sin LLM) y envío automático del PDF con QR.",
    },
    automatizaciones: {
      title: "Automatizaciones (n8n)",
      subtitle:
        "Conectá FacturAI con n8n mediante API Keys Bearer y webhooks firmados HMAC-SHA256.",
    },
    comprobantes: {
      title: "Comprobantes",
      subtitle: `Historial de emisiones y borradores del punto de venta ${pad(workspace.emisor.ptoVta, 4)}.`,
    },
    clientes: {
      title: "Agenda de clientes",
      subtitle: "Guardá CUIT y condición frente al IVA (RG 5616) para facturar más rápido.",
    },
    arca: {
      title: "Conexión con ARCA",
      subtitle: "Diagnóstico en vivo de Web Services SOAP (WSFEv1 y Padrón A5) y guía de delegación.",
    },
  };

  return (
    <div className="app-shell">
      <aside className="rail" aria-label="Navegación principal">
        <div>
          <div className="brand-block">
            <div className="brand-row">
              <div className="brand-mark">FA</div>
              <span className="brand-name">FacturAI</span>
            </div>
            <div className="brand-emisor">
              {workspace.emisor.razonSocial}
              <span className="brand-cuit mono">
                CUIT {formatCuitStr(workspace.emisor.cuit)} · PV {pad(workspace.emisor.ptoVta, 4)}
              </span>
            </div>
          </div>

          <nav className="nav-list">
            <button
              id="nav-whatsapp"
              type="button"
              className="nav-item"
              data-active={tab === "whatsapp"}
              onClick={() => setTab("whatsapp")}
            >
              <span className="nav-item-left">
                <Smartphone size={16} />
                WhatsApp
              </span>
            </button>

            <button
              id="nav-chat"
              type="button"
              className="nav-item"
              data-active={tab === "chat"}
              onClick={() => setTab("chat")}
            >
              <span className="nav-item-left">
                <MessageSquare size={16} />
                Chat web
              </span>
            </button>

            <button
              id="nav-automatizaciones"
              type="button"
              className="nav-item"
              data-active={tab === "automatizaciones"}
              onClick={() => setTab("automatizaciones")}
            >
              <span className="nav-item-left">
                <Workflow size={16} />
                Automatizaciones
              </span>
            </button>

            <button
              id="nav-comprobantes"
              type="button"
              className="nav-item"
              data-active={tab === "comprobantes"}
              onClick={() => setTab("comprobantes")}
            >
              <span className="nav-item-left">
                <FileText size={16} />
                Comprobantes
              </span>
              <span className="nav-count mono">{emitidosCount}</span>
            </button>

            <button
              id="nav-clientes"
              type="button"
              className="nav-item"
              data-active={tab === "clientes"}
              onClick={() => setTab("clientes")}
            >
              <span className="nav-item-left">
                <Users size={16} />
                Clientes
              </span>
              <span className="nav-count mono">{workspace.clientes.length}</span>
            </button>

            <button
              id="nav-arca"
              type="button"
              className="nav-item"
              data-active={tab === "arca"}
              onClick={() => {
                setTab("arca");
                if (!arcaHealth && !checkingArca) {
                  void checkArcaHealth("homologacion");
                }
              }}
            >
              <span className="nav-item-left">
                <Activity size={16} />
                Conexión ARCA
              </span>
            </button>
          </nav>
        </div>

        <div className="rail-footer">
          {workspace.emisor.categoriaMonotributo && workspace.resumen.topeAnualMonotributo && (
            <div className="cap-widget">
              <div className="cap-head">
                <span>Monotributo Cat. {workspace.emisor.categoriaMonotributo}</span>
                <span className="cap-pct mono" data-warn={pctTope >= 80}>
                  {pctTope}%
                </span>
              </div>
              <div className="cap-track">
                <div
                  className="cap-fill"
                  data-warn={pctTope >= 80}
                  style={{ width: `${Math.min(100, pctTope)}%` }}
                />
              </div>
              <div className="cap-sub mono">
                {formatMoney(workspace.resumen.acumuladoUltimos12Meses)} /{" "}
                {formatMoney(workspace.resumen.topeAnualMonotributo)}
              </div>
            </div>
          )}

          <div className="runtime-meta">
            <span>Motor IA: {workspace.runtime.llmProvider}</span>
            <span>
              DB: {workspace.runtime.dbDriver === "postgres" ? "PostgreSQL" : "PostgreSQL local"}
            </span>
            <span>Emisión: {envLabel}</span>
          </div>

          <div className="account-bar">
            <div className="account-info">
              <span className="account-email" title={workspace.user.email}>
                {workspace.user.email}
              </span>
            </div>
            <button
              id="logout-btn"
              type="button"
              className="btn btn-ghost"
              style={{ padding: "5px 8px", fontSize: 12 }}
              onClick={async () => {
                await fetch("/api/auth/logout", { method: "POST" });
                window.location.reload();
              }}
            >
              <LogOut size={13} />
              Salir
            </button>
          </div>
        </div>
      </aside>

      <main className="main-area">
        <header className="topbar">
          <div>
            <h1 className="topbar-title">{pageMeta[tab].title}</h1>
            <p className="topbar-sub">{pageMeta[tab].subtitle}</p>
          </div>
          <div className="env-tag" data-mode={workspace.runtime.arcaMode}>
            <span className="env-dot" />
            {envLabel}
          </div>
        </header>

        {tab === "chat" && (
          <section className="chat-layout" aria-label="Chat de facturación">
            <div className="chat-stream">
              {messages.length === 0 ? (
                <div className="empty-stage">
                  <h2 className="empty-heading">¿Qué facturamos hoy?</h2>
                  <p className="empty-lead">
                    Escribime el cliente, el monto y el concepto. Valido las reglas de ARCA (RG 5616)
                    y te armo la vista previa para que confirmes con un clic.
                  </p>
                  <div className="prompt-grid">
                    {STARTER_PROMPTS.map((p, idx) => (
                      <button
                        id={`starter-prompt-${idx}`}
                        key={p.label}
                        type="button"
                        className="prompt-btn"
                        onClick={() => void sendMessage(p.text)}
                      >
                        <span className="prompt-label">{p.label}</span>
                        <span className="prompt-text">{p.text}</span>
                      </button>
                    ))}
                  </div>
                </div>
              ) : (
                messages.map((msg) => {
                  const linkedComprobante = msg.draftId ? comprobanteMap.get(msg.draftId) : undefined;
                  return (
                    <div key={msg.id} className="msg-row" data-role={msg.role}>
                      {msg.toolEvents && msg.toolEvents.length > 0 && (
                        <div className="tool-trace">
                          {msg.toolEvents.map((ev, i) => (
                            <span key={`${ev.tool}-${i}`} className="tool-chip" data-ok={ev.ok}>
                              <Wrench size={11} />
                              <span className="mono">{ev.tool}</span>
                              <span>· {ev.summary}</span>
                            </span>
                          ))}
                        </div>
                      )}

                      <div className="msg-bubble">{renderMessageText(msg.content)}</div>

                      {linkedComprobante && (
                        <ComprobanteSheet
                          comprobante={linkedComprobante}
                          emisor={workspace.emisor}
                          busy={busyDraftId === linkedComprobante.id}
                          onConfirm={handleConfirmDraft}
                          onCancel={handleCancelDraft}
                        />
                      )}
                    </div>
                  );
                })
              )}

              {sending && (
                <div className="msg-row" data-role="assistant">
                  <div className="msg-bubble">Validando datos y preparando respuesta...</div>
                </div>
              )}
              <div ref={bottomRef} />
            </div>

            <div className="composer-wrap">
              <form
                className="composer"
                onSubmit={(e) => {
                  e.preventDefault();
                  void sendMessage();
                }}
              >
                <textarea
                  id="chat-input"
                  rows={1}
                  placeholder="Ej.: Facturale a Juan Pérez 85.000 por consultoría de noviembre..."
                  value={input}
                  onChange={(e) => setInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.shiftKey) {
                      e.preventDefault();
                      void sendMessage();
                    }
                  }}
                />
                <button
                  id="chat-send-btn"
                  type="submit"
                  className="send-btn"
                  disabled={!input.trim() || sending}
                >
                  <ArrowUp size={15} />
                  Enviar
                </button>
              </form>
              <div className="composer-hint">
                Regla de seguridad: el agente solo crea borradores; la emisión en ARCA requiere tu clic de confirmación.
              </div>
            </div>
          </section>
        )}

        {tab === "whatsapp" && (
          <WhatsAppPanel
            currentPhone={workspace.emisor.whatsappPhone}
            whatsappConfigured={workspace.runtime.whatsappConfigured}
            onWorkspaceChanged={refreshWorkspace}
          />
        )}

        {tab === "automatizaciones" && <IntegrationsPanel />}

        {tab === "comprobantes" && (
          <section className="page-section" aria-label="Listado de comprobantes">
            <div className="section-toolbar">
              <div className="segmented" role="tablist">
                {(["todos", "emitido", "borrador"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    data-active={ledgerFilter === f}
                    onClick={() => setLedgerFilter(f)}
                  >
                    {f === "todos" ? "Todos" : f === "emitido" ? "Emitidos" : "Borradores"}
                  </button>
                ))}
              </div>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => setTab("chat")}
              >
                <Plus size={15} />
                Nuevo comprobante
              </button>
            </div>

            <div className="panel">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>Comprobante</th>
                    <th>Fecha</th>
                    <th>Receptor</th>
                    <th>CAE</th>
                    <th style={{ textAlign: "right" }}>Total</th>
                    <th>Estado</th>
                    <th style={{ textAlign: "right" }}>Acciones</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLedger.map((c) => {
                    const label = c.clase === "nota_credito" ? `NC ${c.letra}` : `Factura ${c.letra}`;
                    const nro =
                      c.cbteNro !== undefined
                        ? `${pad(c.ptoVta, 4)}-${pad(c.cbteNro, 8)}`
                        : "Sin numerar";
                    return (
                      <tr key={c.id}>
                        <td>
                          <strong>{label}</strong>
                          <div className="mono" style={{ fontSize: 12, color: "var(--ink-tertiary)" }}>
                            {nro}
                          </div>
                        </td>
                        <td className="mono">{formatDate(c.fechaEmision)}</td>
                        <td>{c.receptor.nombre}</td>
                        <td className="mono" style={{ fontSize: 12 }}>
                          {c.cae ?? "—"}
                        </td>
                        <td className="mono" style={{ textAlign: "right", fontWeight: 600 }}>
                          {formatMoney(c.impTotal, c.moneda)}
                        </td>
                        <td>
                          <span className="status-pill" data-status={c.estado}>
                            {c.estado}
                          </span>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div className="btn-group" style={{ justifyContent: "flex-end" }}>
                            {c.estado === "emitido" && (
                              <>
                                <a
                                  href={`/api/comprobantes/${c.id}/pdf`}
                                  target="_blank"
                                  rel="noreferrer"
                                  className="btn btn-secondary"
                                  style={{ padding: "5px 10px", fontSize: 12 }}
                                >
                                  <FileDown size={13} />
                                  PDF
                                </a>
                                {c.clase === "factura" && c.cbteNro && (
                                  <button
                                    type="button"
                                    className="btn btn-ghost"
                                    style={{ padding: "5px 9px", fontSize: 12 }}
                                    onClick={() => void sendMessage(`Anulá la factura ${c.cbteNro}`)}
                                  >
                                    <RotateCcw size={13} />
                                    Anular
                                  </button>
                                )}
                              </>
                            )}
                            {c.estado === "borrador" && (
                              <button
                                type="button"
                                className="btn btn-confirm"
                                style={{ padding: "5px 10px", fontSize: 12 }}
                                disabled={busyDraftId === c.id}
                                onClick={() => void handleConfirmDraft(c.id)}
                              >
                                Confirmar
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "clientes" && (
          <section className="page-section" aria-label="Agenda de clientes">
            <div className="section-toolbar">
              <span style={{ fontSize: 13.5, color: "var(--ink-secondary)" }}>
                {workspace.clientes.length} clientes disponibles para autocompletado del agente.
              </span>
              <button
                id="toggle-new-client-btn"
                type="button"
                className="btn btn-primary"
                onClick={() => setShowNewClient((v) => !v)}
              >
                <Plus size={15} />
                {showNewClient ? "Cerrar formulario" : "Agregar cliente"}
              </button>
            </div>

            {showNewClient && (
              <form className="panel" onSubmit={handleCreateClient}>
                <div className="form-grid">
                  <div className="field">
                    <label htmlFor="cli-nombre">Nombre o Razón Social</label>
                    <input
                      id="cli-nombre"
                      required
                      value={cliNombre}
                      onChange={(e) => setCliNombre(e.target.value)}
                      placeholder="Ej.: Estudio Sur S.A."
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="cli-cond-iva">Condición frente al IVA (RG 5616)</label>
                    <select
                      id="cli-cond-iva"
                      value={cliCondIva}
                      onChange={(e) => setCliCondIva(Number(e.target.value))}
                    >
                      <option value={6}>Responsable Monotributo (6)</option>
                      <option value={1}>IVA Responsable Inscripto (1)</option>
                      <option value={5}>Consumidor Final (5)</option>
                      <option value={4}>IVA Sujeto Exento (4)</option>
                      <option value={13}>Monotributista Social (13)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="cli-doc-tipo">Tipo de documento</label>
                    <select
                      id="cli-doc-tipo"
                      value={cliDocTipo}
                      onChange={(e) => setCliDocTipo(Number(e.target.value))}
                    >
                      <option value={80}>CUIT (80)</option>
                      <option value={96}>DNI (96)</option>
                      <option value={99}>Sin identificar (99)</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor="cli-doc-nro">Número de documento</label>
                    <input
                      id="cli-doc-nro"
                      className="mono"
                      value={cliDocNro}
                      onChange={(e) => setCliDocNro(e.target.value)}
                      placeholder="30-71543210-9"
                      disabled={cliDocTipo === 99}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor="cli-email">Email (opcional)</label>
                    <input
                      id="cli-email"
                      type="email"
                      value={cliEmail}
                      onChange={(e) => setCliEmail(e.target.value)}
                      placeholder="admin@cliente.com.ar"
                    />
                  </div>
                </div>
                <div className="form-footer">
                  <span className="error-text">{cliError ?? ""}</span>
                  <button
                    id="save-client-btn"
                    type="submit"
                    className="btn btn-primary"
                    disabled={savingClient}
                  >
                    {savingClient ? "Guardando..." : "Guardar en agenda"}
                  </button>
                </div>
              </form>
            )}

            <div className="panel">
              <table className="ledger-table">
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th>Documento</th>
                    <th>Condición IVA</th>
                    <th>Email</th>
                    <th style={{ textAlign: "right" }}>Acción</th>
                  </tr>
                </thead>
                <tbody>
                  {workspace.clientes.map((cli) => (
                    <tr key={cli.id}>
                      <td>
                        <strong>{cli.nombre}</strong>
                      </td>
                      <td className="mono">
                        {cli.docTipo === 80
                          ? formatCuitStr(cli.docNro)
                          : cli.docTipo === 96
                            ? `DNI ${cli.docNro}`
                            : "Consumidor Final"}
                      </td>
                      <td>{IVA_LABELS[cli.condicionIvaId] ?? `Cód. ${cli.condicionIvaId}`}</td>
                      <td style={{ color: "var(--ink-secondary)" }}>{cli.email ?? "—"}</td>
                      <td style={{ textAlign: "right" }}>
                        <button
                          type="button"
                          className="btn btn-secondary"
                          style={{ padding: "5px 10px", fontSize: 12 }}
                          onClick={() => {
                            setInput(`Facturale a ${cli.nombre} `);
                            setTab("chat");
                          }}
                        >
                          Facturar
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        )}

        {tab === "arca" && (
          <section className="page-section" aria-label="Estado de conexión con ARCA">
            <div className="section-toolbar">
              <div className="segmented">
                <button
                  type="button"
                  data-active={arcaEnvCheck === "homologacion"}
                  onClick={() => void checkArcaHealth("homologacion")}
                >
                  Homologación
                </button>
                <button
                  type="button"
                  data-active={arcaEnvCheck === "produccion"}
                  onClick={() => void checkArcaHealth("produccion")}
                >
                  Producción
                </button>
              </div>
              <button
                id="check-arca-btn"
                type="button"
                className="btn btn-primary"
                disabled={checkingArca}
                onClick={() => void checkArcaHealth(arcaEnvCheck)}
              >
                <RefreshCw size={14} />
                {checkingArca ? "Consultando ARCA..." : "Verificar conexión en vivo"}
              </button>
            </div>

            {arcaHealth && (
              <div className="status-grid">
                <div className="service-card">
                  <h3>WSFEv1 · Facturación Electrónica ({arcaHealth.env})</h3>
                  {arcaHealth.wsfev1 ? (
                    <>
                      <div className="kv-row">
                        <span>AppServer</span>
                        <span className="mono ok-badge">{arcaHealth.wsfev1.appServer}</span>
                      </div>
                      <div className="kv-row">
                        <span>DbServer</span>
                        <span className="mono ok-badge">{arcaHealth.wsfev1.dbServer}</span>
                      </div>
                      <div className="kv-row">
                        <span>AuthServer</span>
                        <span className="mono ok-badge">{arcaHealth.wsfev1.authServer}</span>
                      </div>
                      <div className="kv-row">
                        <span>Latencia SOAP</span>
                        <span className="mono">{arcaHealth.latencyMs} ms</span>
                      </div>
                    </>
                  ) : (
                    <span className="error-text">{arcaHealth.error}</span>
                  )}
                </div>

                <div className="service-card">
                  <h3>Padrón A5 · Constancia de Inscripción ({arcaHealth.env})</h3>
                  {arcaHealth.padronA5 ? (
                    <>
                      <div className="kv-row">
                        <span>AppServer</span>
                        <span className="mono ok-badge">{arcaHealth.padronA5.appServer}</span>
                      </div>
                      <div className="kv-row">
                        <span>DbServer</span>
                        <span className="mono ok-badge">{arcaHealth.padronA5.dbServer}</span>
                      </div>
                      <div className="kv-row">
                        <span>AuthServer</span>
                        <span className="mono ok-badge">{arcaHealth.padronA5.authServer}</span>
                      </div>
                      <div className="kv-row">
                        <span>Modo emisión local</span>
                        <span className="mono">{envLabel}</span>
                      </div>
                    </>
                  ) : (
                    <span className="error-text">{arcaHealth.error}</span>
                  )}
                </div>
              </div>
            )}

            <div className="panel">
              <div className="fiscal-banner">
                <span>Checklist de onboarding en ARCA (delegación sin compartir tu clave fiscal)</span>
              </div>
              <ol className="step-list">
                <li>
                  <strong>Crear un punto de venta Web Services:</strong> en ARCA →{" "}
                  <em>Administración de puntos de venta y domicilios</em>, dá de alta un punto de venta
                  tipo <strong>Factura Electrónica – Monotributo – Web Services</strong> (el de
                  Comprobantes en línea no sirve).
                </li>
                <li>
                  <strong>Delegar el servicio:</strong> en el{" "}
                  <em>Administrador de Relaciones de Clave Fiscal</em>, delegá{" "}
                  <code>Facturación Electrónica (wsfe)</code> y{" "}
                  <code>Consulta Padrón Alcance 5</code> al CUIT de la plataforma.
                </li>
                <li>
                  <strong>Activar certificado en este entorno:</strong> cargá{" "}
                  <code>ARCA_CERT_PATH</code>, <code>ARCA_KEY_PATH</code> y <code>ARCA_CUIT</code> en{" "}
                  <code>.env</code> (y opcionalmente una API key de Gemini, OpenAI o Claude para usar el
                  LLM real en vez del motor demo local).
                </li>
              </ol>
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
