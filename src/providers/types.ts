import type { Usage } from "../meter.ts";

export interface ToolCall { id: string; name: string; args: unknown }

/** One model call. `items` are appended to the transcript exactly as given, in the API's native format. */
export interface TurnResult { items: any[]; calls: ToolCall[]; text: string; usage: Usage; stopNote?: string }

export interface StreamSink {
  text?(delta: string): void;
  reasoning?(delta: string): void;
  retry?(message: string): void;
}

export interface SendOptions { model: string; effort: string; signal?: AbortSignal; sink?: StreamSink; sessionId: string }

/** A wire format: Responses, Anthropic Messages or Chat Completions. The transcript is always in this format. */
export interface Adapter {
  readonly api: "responses" | "anthropic" | "chat";
  /** How the system prompt names this API's image part ({image_part}). */
  readonly imagePart: string;
  send(prompt: string, transcript: any[], opts: SendOptions): Promise<TurnResult>;
  /** Append a user message (merging into a trailing user turn where the API needs strict alternation). */
  appendUser(transcript: any[], text: string): void;
  /** Tool results for this turn's calls, with `note` (the footer and any harness notices) after the last one. */
  toolResults(results: { call: ToolCall; output: string }[], note: string): any[];
  /** Append harness text to the end of the transcript's last tool result or user turn. */
  appendNote(transcript: any[], note: string): void;
  /** Structural check of an edited transcript; returns an error message or null. */
  validate(transcript: unknown): string | null;
}

export class APIError extends Error {
  readonly status: number;
  readonly body: string;
  constructor(status: number, body: string, message?: string) {
    super(message ?? `HTTP ${status}: ${body.slice(0, 600)}`);
    this.status = status; this.body = body;
  }
}

/** HTTP statuses with which an API refuses the request body itself (as an edited transcript can make it). */
export const isInputRejection = (e: unknown) => e instanceof APIError && [400, 413, 422].includes(e.status);

export class Interrupted extends Error { constructor() { super("interrupted"); } }
