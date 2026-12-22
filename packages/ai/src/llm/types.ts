export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | ChatContentPart[];
}

/** Multimodal content (OpenAI format) for vision-capable models. */
export type ChatContentPart =
  | { type: 'text'; text: string }
  | { type: 'image_url'; image_url: { url: string } };

export interface ChatOptions {
  json?: boolean;
  temperature?: number;
  maxTokens?: number;
  signal?: AbortSignal;
  /**
   * Streams the reply: called with each piece of text as the model writes it (the full reply is still
   * returned). Providers that can't stream call it once with the whole reply.
   */
  onToken?: (text: string) => void;
  /**
   * Longest wait for a short rate limit to reset before giving up on this model (ms). Someone waiting in a
   * conversation should get the next model at once instead; background jobs can wait.
   */
  maxRateLimitWaitMs?: number;
  /**
   * Gives up on this model when it hasn't started answering within this long (ms): the first words when
   * streaming, the reply otherwise. In a conversation, a stalled model hands over to the next one quickly.
   */
  firstTokenTimeoutMs?: number;
  /**
   * Gives up on this model when its stream goes quiet for this long (ms) after it started: a reply that
   * stops halfway hands over to the next model instead of leaving the listener waiting.
   */
  idleTimeoutMs?: number;
  /**
   * Called when a reply that had started streaming broke off and another model starts it again from the
   * beginning. Without it, a reply that broke off after streaming started is an error.
   */
  onRestart?: () => void;
  /**
   * Tries models that are resting after a limit or a slow start too (not ones that are missing): for a
   * second try at a reply someone is waiting for, when the first round found no model.
   */
  tryResting?: boolean;
}

export interface ChatResult {
  content: string;
  usage: { promptTokens: number; completionTokens: number };
}

export interface LlmClient {
  readonly provider: string;
  readonly model: string;
  /** Prompt plus output tokens one request may use, when the provider caps it. */
  readonly requestTokenLimit?: number;
  chat(messages: ChatMessage[], options?: ChatOptions): Promise<ChatResult>;
}

export class LlmError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    /** For 429s: how long until the provider's limit resets, when it said. */
    public readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export function textOf(content: ChatMessage['content']): string {
  return typeof content === 'string' ? content : content.map((p) => (p.type === 'text' ? p.text : '[image]')).join('\n');
}
