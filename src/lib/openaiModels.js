export const OPENAI_MODELS = [
  { id: "gpt-4o-mini", label: "GPT-4o mini" },
  { id: "gpt-4o", label: "GPT-4o" },
  { id: "gpt-4.1-mini", label: "GPT-4.1 mini" },
  { id: "gpt-4.1", label: "GPT-4.1" },
]

export const DEFAULT_OPENAI_MODEL = "gpt-4o"

export function isSupportedOpenAIModel(model) {
  return OPENAI_MODELS.some((entry) => entry.id === model)
}
