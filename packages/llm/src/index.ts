import { z } from 'zod';

/** The only code that talks to the language model. Nothing else knows which provider or route is in use. */
export interface Llm {
  /** Asks one question and returns an answer that has been checked against the wanted shape. */
  ask<T>(question: Question<T>): Promise<T>;
  /** Fails when the model does not exist or cannot be reached. Meant for startup. */
  check(): Promise<void>;
}

export type Question<T> = {
  /** Our own instructions. */
  instructions: string;
  /** The question itself. Untrusted text belongs in here, marked as data. */
  text: string;
  answer: z.ZodType<T>;
  /** Give up after this long, retries included. */
  timeoutMs?: number;
};

export type LlmSettings =
  | { kind: 'connector'; baseUrl: string; model: string }
  | { kind: 'direct'; baseUrl: string; model: string; apiKey: string };

export type LlmErrorCode = 'no_such_model' | 'unavailable' | 'bad_answer';

export class LlmError extends Error {
  readonly code: LlmErrorCode;

  constructor(code: LlmErrorCode, message: string) {
    super(message);
    this.name = 'LlmError';
    this.code = code;
  }
}

type Tools = { fetch?: typeof fetch; sleep?: (ms: number) => Promise<void> };
type GeminiAnswer = {
  candidates?: { content?: { parts?: { text?: string; thought?: boolean }[] }; finishReason?: string }[];
};

const WAITS_MS = [1500, 4000, 10_000];
const ONE_CALL_MS = 30_000;

export function createLlm(settings: LlmSettings, tools: Tools = {}): Llm {
  const send = tools.fetch ?? fetch;
  const sleep = tools.sleep ?? ((ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const model = `${settings.baseUrl}/v1beta/models/${encodeURIComponent(settings.model)}`;
  const url = `${model}:generateContent`;
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  // Through the connector no key is sent at all: the gateway adds it.
  if (settings.kind === 'direct') headers['x-goog-api-key'] = settings.apiKey;

  return {
    async check() {
      // Counting tokens is free, and the connector passes it on. It does not when a model is only looked up.
      const body = JSON.stringify({ contents: [{ parts: [{ text: 'x' }] }] });
      let response: Response;
      try {
        const signal = AbortSignal.timeout(15_000);
        response = await send(`${model}:countTokens`, { method: 'POST', headers, body, signal });
      } catch (error) {
        throw new LlmError('unavailable', `The language model did not answer (${(error as Error).name}).`);
      }
      if (!response.ok) throw await explainStatus(response, settings.model);
      await response.body?.cancel();
    },

    async ask(question) {
      const stopAt = Date.now() + (question.timeoutMs ?? 60_000);
      const body = JSON.stringify({
        systemInstruction: { parts: [{ text: question.instructions }] },
        contents: [{ role: 'user', parts: [{ text: question.text }] }],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 4096,
          responseMimeType: 'application/json',
          responseJsonSchema: z.toJSONSchema(question.answer, { target: 'draft-7' }),
        },
      });

      let problem = new LlmError('unavailable', 'The language model was not asked.');
      for (let attempt = 0; attempt <= WAITS_MS.length; attempt++) {
        if (attempt > 0) {
          const wait = WAITS_MS[attempt - 1] ?? 0;
          if (Date.now() + wait > stopAt) break;
          await sleep(wait);
        }
        try {
          const timeout = Math.max(1000, Math.min(ONE_CALL_MS, stopAt - Date.now()));
          const response = await send(url, {
            method: 'POST',
            headers,
            body,
            signal: AbortSignal.timeout(timeout),
          });
          if (response.ok) return readAnswer((await response.json()) as GeminiAnswer, question.answer);
          problem = await explainStatus(response, settings.model);
          // Asking again only helps when the service was busy or broken.
          if (response.status !== 429 && response.status < 500) throw problem;
        } catch (error) {
          if (error instanceof LlmError) {
            problem = error;
            if (error.code !== 'bad_answer') throw error;
          } else {
            problem = new LlmError(
              'unavailable',
              `The language model did not answer (${(error as Error).name}).`,
            );
          }
        }
      }
      throw problem;
    },
  };
}

function readAnswer<T>(answer: GeminiAnswer, shape: z.ZodType<T>): T {
  const candidate = answer.candidates?.[0];
  const text = candidate?.content?.parts
    ?.filter((part) => !part.thought)
    .map((part) => part.text ?? '')
    .join('');
  if (!text)
    throw new LlmError(
      'bad_answer',
      `The answer was empty (${candidate?.finishReason ?? 'no reason given'}).`,
    );
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new LlmError('bad_answer', 'The answer was not JSON.');
  }
  const parsed = shape.safeParse(value);
  if (!parsed.success) throw new LlmError('bad_answer', 'The answer did not have the wanted shape.');
  return parsed.data;
}

async function explainStatus(response: Response, model: string): Promise<LlmError> {
  await response.body?.cancel();
  if (response.status === 404) {
    return new LlmError(
      'no_such_model',
      `The model "${model}" does not exist or cannot be used here. Check GEMINI_MODEL.`,
    );
  }
  return new LlmError('unavailable', `The language model answered with HTTP ${response.status}.`);
}
