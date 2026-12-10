import { anthropic } from "@ai-sdk/anthropic";
import { google } from "@ai-sdk/google";
import { createOpenAI, openai } from "@ai-sdk/openai";
import type { LanguageModel } from "ai";

export type SupportedProvider = "google" | "openai" | "anthropic" | "groq";

export interface ResolvedModel {
  provider: SupportedProvider;
  modelId: string;
  model: LanguageModel;
}

/**
 * Resuelve el proveedor de LLM a partir de variables de entorno.
 * Permite cambiar entre Gemini, OpenAI, Claude y Meta Llama (vía Groq / OpenAI-compatible)
 * sin tocar el código del agente.
 * Devuelve `null` si no hay ninguna API key configurada (activa el modo demo local).
 */
export function resolveLanguageModel(
  env: Record<string, string | undefined> = process.env,
): ResolvedModel | null {
  const preferred = env.LLM_PROVIDER?.toLowerCase();
  const customModel = env.LLM_MODEL;

  const tryGoogle = (): ResolvedModel | null => {
    if (!env.GOOGLE_GENERATIVE_AI_API_KEY) return null;
    const modelId = customModel || "gemini-2.5-flash";
    return { provider: "google", modelId, model: google(modelId) };
  };

  const tryOpenAI = (): ResolvedModel | null => {
    if (!env.OPENAI_API_KEY) return null;
    const modelId = customModel || "gpt-4o-mini";
    if (env.OPENAI_BASE_URL) {
      const custom = createOpenAI({
        apiKey: env.OPENAI_API_KEY,
        baseURL: env.OPENAI_BASE_URL,
      });
      return { provider: "openai", modelId, model: custom(modelId) };
    }
    return { provider: "openai", modelId, model: openai(modelId) };
  };

  const tryAnthropic = (): ResolvedModel | null => {
    if (!env.ANTHROPIC_API_KEY) return null;
    const modelId = customModel || "claude-sonnet-4-5";
    return { provider: "anthropic", modelId, model: anthropic(modelId) };
  };

  const tryGroqLlama = (): ResolvedModel | null => {
    if (!env.GROQ_API_KEY) return null;
    const modelId = customModel || "llama-3.3-70b-versatile";
    const groq = createOpenAI({
      apiKey: env.GROQ_API_KEY,
      baseURL: "https://api.groq.com/openai/v1",
    });
    return { provider: "groq", modelId, model: groq(modelId) };
  };

  if (preferred === "google") return tryGoogle();
  if (preferred === "openai") return tryOpenAI();
  if (preferred === "anthropic") return tryAnthropic();
  if (preferred === "groq" || preferred === "llama" || preferred === "meta") {
    return tryGroqLlama();
  }

  return tryGoogle() ?? tryOpenAI() ?? tryAnthropic() ?? tryGroqLlama();
}
