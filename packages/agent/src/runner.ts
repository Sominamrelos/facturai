import { generateText, stepCountIs, type LanguageModel } from "ai";
import { runLocalDemoAgent } from "./fallback";
import { resolveLanguageModel } from "./model";
import { buildSystemPrompt } from "./prompt";
import { createFacturaiTools } from "./tools";
import type { AgentMessage, AgentStore, AgentTurnResult, ComprobanteRecord, ToolEvent } from "./types";

function todayArgentinaIso(now: Date = new Date()): string {
  const ar = new Date(now.getTime() - 3 * 60 * 60 * 1000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${ar.getUTCFullYear()}-${pad(ar.getUTCMonth() + 1)}-${pad(ar.getUTCDate())}`;
}

export interface RunAgentOptions {
  store: AgentStore;
  messages: AgentMessage[];
  /** Modelo explícito opcional (útil para tests o override por usuario) */
  model?: LanguageModel;
  providerLabel?: string;
}

/**
 * Ejecuta un turno conversacional del agente FacturAI.
 * Si hay una API key de LLM configurada (Gemini, OpenAI o Claude), usa Vercel AI SDK con tool calling.
 * Si no hay API key, usa automáticamente el motor conversacional demo local con las mismas tools y reglas ARCA.
 */
export async function runFacturaiAgent(options: RunAgentOptions): Promise<AgentTurnResult> {
  const toolEvents: ToolEvent[] = [];
  let draftCreated: ComprobanteRecord | undefined;

  const tools = createFacturaiTools(options.store, {
    onToolEvent: (ev) => toolEvents.push(ev),
    onDraftCreated: (draft) => {
      draftCreated = draft;
    },
  });

  const resolved = options.model
    ? { model: options.model, provider: options.providerLabel ?? "custom", modelId: "" }
    : resolveLanguageModel();

  if (!resolved) {
    return runLocalDemoAgent({
      messages: options.messages,
      tools,
      toolEvents,
      getDraftCreated: () => draftCreated,
    });
  }

  const emisor = await options.store.getEmisor();
  const system = buildSystemPrompt(emisor, todayArgentinaIso());

  const windowedMessages = options.messages.slice(-20);

  const result = await generateText({
    model: resolved.model,
    system,
    messages: windowedMessages,
    tools,
    stopWhen: stepCountIs(6),
  });

  return {
    reply: result.text.trim() || "Listo, revisá la vista previa del comprobante.",
    draftCreated,
    toolEvents,
    mode: "llm",
    provider: resolved.modelId ? `${resolved.provider}/${resolved.modelId}` : resolved.provider,
  };
}
