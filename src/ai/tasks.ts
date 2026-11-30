// One row per AI endpoint. Adding an endpoint = add a row here + a prompts/<task>.md file.

/**
 * How the reply is wrapped, kept identical to the original v1 responses so callers don't change:
 * - data:     { status: true, data }        (JSON parsed when the model returns JSON)
 * - reply:    { reply }                     (raw text, formerly the Assistants endpoints)
 * - guidance: { status: true, data }        where a { reply } wrapper from the model is unwrapped
 */
export type ResponseShape = "data" | "reply" | "guidance";

export interface AITask {
  /** URL path segment and prompt file name (prompts/<key>.md) */
  key: string;
  shape: ResponseShape;
}

export const AI_TASKS: readonly AITask[] = [
  { key: "summary", shape: "data" },
  { key: "parts", shape: "reply" },
  { key: "maintenance", shape: "data" },
  { key: "guidance", shape: "guidance" },
  { key: "inspection", shape: "data" },
  { key: "drivecycle", shape: "data" },
  { key: "partlookup", shape: "data" },
  { key: "advisor", shape: "reply" },
  { key: "dtcDefinition", shape: "data" },
  { key: "dtcLookup", shape: "data" },
];
