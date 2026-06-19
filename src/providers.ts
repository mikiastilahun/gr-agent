import { createProviderRegistry, type LanguageModel } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createAnthropic } from "@ai-sdk/anthropic";
import { createOpenAI } from "@ai-sdk/openai";

export const KNOWN_PROVIDERS = ["google", "anthropic", "openai"] as const;
export type KnownProvider = (typeof KNOWN_PROVIDERS)[number];

/** A registry over the three supported providers, keyed by their env API keys. */
export function buildRegistry() {
  return createProviderRegistry({
    google: createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_API_KEY }),
    anthropic: createAnthropic({ apiKey: process.env.ANTHROPIC_API_KEY }),
    openai: createOpenAI({ apiKey: process.env.OPENAI_API_KEY }),
  });
}

let registry: ReturnType<typeof buildRegistry> | undefined;

function getRegistry() {
  return (registry ??= buildRegistry());
}

/**
 * Resolve a "provider:model" id to an AI SDK language model. The provider must
 * be one of KNOWN_PROVIDERS; settings (temperature, etc.) are applied at call
 * time, not here.
 */
export function resolveModel(modelId: string): LanguageModel {
  const sep = modelId.indexOf(":");
  if (sep <= 0) {
    throw new Error(`Invalid model id "${modelId}"; expected "provider:model" (e.g. "openai:gpt-4o")`);
  }
  const provider = modelId.slice(0, sep);
  if (!KNOWN_PROVIDERS.includes(provider as KnownProvider)) {
    throw new Error(`Unknown provider "${provider}"; supported: ${KNOWN_PROVIDERS.join(", ")}`);
  }
  return getRegistry().languageModel(modelId as `${KnownProvider}:${string}`);
}
