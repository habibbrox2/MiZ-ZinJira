/**
 * MIZ Model Adapter Level 3: Text-Only Model
 *
 * Enables text-only model communication with `<MIZ_ACTION>...</MIZ_ACTION>` delimiters.
 * Detects model capabilities, generates text prompts, and parses action delimiters.
 *
 * Design notes:
 - Level 3 adapters detect if a model supports only text output.
 - Action parsing uses `<MIZ_ACTION>` delimiters with JSON content.
 - Clarification requests help resolve ambiguous model output.
 - Fallback prompts provide recovery strategies on parse failure.
*/

export interface ParsedAction { tool: string; arguments: Record<string, unknown>; }

/** Generate a text prompt with action descriptions for text-only models. */
export function generateTextPrompt(action: string, context: string): string {
  const payload = {
    tool: "file.write",
    arguments: {
      target: "",
      candidateContent: "",
      purpose: action,
      riskSummary: "Operation: " + action,
    },
  };
  return "Context: " + context + "\n<MIZ_ACTION>\n" + JSON.stringify(payload, null, 2) + "\n</MIZ_ACTION>";
}
/** Parse `<MIZ_ACTION>...</MIZ_ACTION>` delimiters from model text output. */
export function parseTextOnlyOutput(output: string): ParsedAction | null {
  const match = output.match(/<MIZ_ACTION>\s*(\{[\s\S]*?\})\s*<\/MIZ_ACTION>/i);
  if (!match) return null;

  let parsed: any;
  try {
    parsed = JSON.parse(match[1]);
  } catch {
    return null;
  }

  return {
    tool: parsed.tool || "",
    arguments: parsed.arguments || {},
  };
}

/** Generate a clarification request for ambiguous model output. */
export function requestClarification(ambiguousPoints: string[]): string {
  const points = ambiguousPoints.map((point) => `- ${point}`).join("\n");
  return `I need clarification on the following points:\n${points}\nPlease provide the missing information.`;
}

/** Generate a fallback prompt when the original parse fails. */
export function generateFallbackPrompt(original: string, error: string): string {
  return `The previous action could not be parsed: ${error}\n\nOriginal output:\n${original}\n\nPlease retry with a valid <MIZ_ACTION>...</MIZ_ACTION> block.`;
}


export default generateTextPrompt;
