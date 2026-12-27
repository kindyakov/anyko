import { z } from 'zod';

import {
  captureProviderStream,
  isProviderStream,
  providerStreamData,
  ProviderStreamIdleError,
} from './provider-stream';

const tokens = z.number().int().min(0).max(2_147_483_647);
const usageSchema = z.object({
  prompt_tokens: tokens.nullish(),
  completion_tokens: tokens.nullish(),
  cost: z.number().nonnegative().nullish().catch(null),
  prompt_tokens_details: z
    .object({ cached_tokens: tokens.nullish() })
    .nullish(),
  completion_tokens_details: z
    .object({ reasoning_tokens: tokens.nullish() })
    .nullish(),
});

const toolCall = z.object({
  index: z.number().nullish(),
  id: z.string().nullish(),
  type: z.string().optional(),
  function: z
    .object({
      name: z.string().nullish(),
      arguments: z.string().nullish(),
    })
    .optional(),
});
const message = z.object({
  role: z.string().optional(),
  tool_call_id: z.string().optional(),
  tool_calls: z.array(toolCall).nullish(),
  content: z
    .union([
      z.string(),
      z.array(
        z
          .object({ type: z.string(), text: z.string().optional() })
          .transform(({ type, text }) =>
            type === 'text' || type === 'output_text'
              ? { type, text }
              : { type },
          ),
      ),
    ])
    .nullish(),
});
const requestSchema = z.object({
  model: z.string().optional(),
  stream: z.boolean().optional(),
  max_tokens: tokens.optional(),
  response_format: z.json().optional(),
  tool_choice: z.json().optional(),
  parallel_tool_calls: z.boolean().optional(),
  reasoning: z.json().optional(),
  messages: z.array(message),
  tools: z
    .array(
      z.object({
        type: z.literal('function'),
        function: z.object({
          name: z.string(),
          description: z.string().optional(),
          parameters: z.json().optional(),
        }),
      }),
    )
    .optional(),
});
const responseChoices = z.array(
  z.object({
    index: z.number().optional(),
    message: message.nullish(),
    delta: message.nullish(),
    finish_reason: z.string().nullish(),
  }),
);
const responseEnvelope = z.object({
  choices: z.unknown().optional(),
  usage: z.unknown().optional(),
});

function parseResponse(raw: unknown) {
  const parsed = responseEnvelope.safeParse(raw);
  return {
    choices: responseChoices.safeParse(parsed.data?.choices).data ?? [],
    usage: usageSchema.safeParse(parsed.data?.usage).data,
  };
}

interface ProviderResult {
  status: 'responded' | 'failed';
  output: string | null;
  errorCode: string | null;
  durationMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedInputTokens: number | null;
  reasoningTokens: number | null;
}

export class ProviderHistoryError extends Error {}

/** Reserve a call before checking access and entering the transport. */
export type ProviderCallObserver = (input: string | null) => Promise<{
  finish: (result: ProviderResult, cost?: number | null) => Promise<void>;
  release: () => Promise<void>;
  acceptResponse?: () => Promise<void>;
}>;

function readStreamResponse(raw: string) {
  return providerStreamData(raw).flatMap((data) => {
    try {
      return [parseResponse(JSON.parse(data))];
    } catch {
      return [];
    }
  });
}

export async function readProviderRequest(
  request: Parameters<typeof fetch>[0],
  init?: RequestInit,
) {
  const raw: unknown =
    typeof init?.body === 'string'
      ? JSON.parse(init.body)
      : request instanceof Request
        ? await request.clone().json()
        : null;
  return requestSchema.safeParse(raw).data ?? null;
}

export function observeProviderFetch(
  transport: typeof fetch,
  observe?: ProviderCallObserver,
  assertCurrent?: () => Promise<void>,
): typeof fetch {
  const observed: typeof fetch = Object.assign(
    async (...args: Parameters<typeof fetch>) => {
      const [request, init] = args;
      const send = () => transport(request, { ...init, redirect: 'manual' });
      const signal =
        init?.signal ??
        (request instanceof Request ? request.signal : undefined);
      signal?.throwIfAborted();
      const reservation = await observe?.(
        await readProviderRequest(request, init)
          .then((prompt) => prompt && JSON.stringify(prompt))
          .catch(() => null),
      );
      try {
        signal?.throwIfAborted();
        await assertCurrent?.();
        signal?.throwIfAborted();
      } catch (error) {
        await reservation?.release().catch(() => {});
        throw error;
      }
      if (!reservation) return send();
      const started = performance.now();
      const report = async (
        response: Response | undefined,
        payloads: ReturnType<typeof parseResponse>[],
        error?: unknown,
      ) => {
        const usage = payloads
          .flatMap(({ usage }) => (usage ? [usage] : []))
          .reverse();
        const lastKnown = (
          read: (
            value: z.infer<typeof usageSchema>,
          ) => number | null | undefined,
        ) => usage.map(read).find((value) => value != null) ?? null;
        const choices = payloads.flatMap((payload) => payload.choices);
        const complete =
          response?.ok &&
          error === undefined &&
          (isProviderStream(response)
            ? choices.some(({ finish_reason }) => Boolean(finish_reason))
            : choices.some(({ message }) => Boolean(message)));
        const result: ProviderResult = {
          status: complete ? 'responded' : 'failed',
          // Error bodies and provider reasoning are outside the history contract.
          output: complete ? JSON.stringify(choices) : null,
          errorCode:
            error instanceof ProviderStreamIdleError
              ? 'LLM_STREAM_IDLE'
              : !response || error !== undefined
                ? 'TRANSPORT_ERROR'
                : !response.ok
                  ? `HTTP_${String(response.status)}`
                  : !complete
                    ? 'RESPONSE_UNREADABLE'
                    : null,
          durationMs: Math.round(performance.now() - started),
          inputTokens: lastKnown((entry) => entry.prompt_tokens),
          outputTokens: lastKnown((entry) => entry.completion_tokens),
          cachedInputTokens: lastKnown(
            (entry) => entry.prompt_tokens_details?.cached_tokens,
          ),
          reasoningTokens: lastKnown(
            (entry) => entry.completion_tokens_details?.reasoning_tokens,
          ),
        };
        try {
          await reservation.finish(
            result,
            lastKnown((entry) => entry.cost),
          );
        } catch (recordingError) {
          if (
            complete &&
            choices.some(
              ({ message, delta }) =>
                message?.tool_calls?.length || delta?.tool_calls?.length,
            )
          )
            throw new ProviderHistoryError('LLM_HISTORY_UNAVAILABLE', {
              cause: recordingError,
            });
        }
        if (complete && reservation.acceptResponse) {
          try {
            await reservation.acceptResponse();
          } catch (recordingError) {
            throw new ProviderHistoryError('LLM_HISTORY_UNAVAILABLE', {
              cause: recordingError,
            });
          }
        }
      };
      let response: Response;
      try {
        response = await send();
      } catch (error) {
        await report(undefined, [], error).catch(() => {});
        throw error;
      }
      if (response.body && isProviderStream(response)) {
        return captureProviderStream(response, (raw, error) => {
          return report(response, readStreamResponse(raw), error);
        });
      }
      const body = await response
        .clone()
        .text()
        .then(
          (raw) => {
            try {
              return { payloads: [parseResponse(JSON.parse(raw))] };
            } catch {
              return { payloads: [] };
            }
          },
          (error: unknown) => ({ payloads: [], error }),
        );
      await report(
        response,
        body.payloads,
        'error' in body ? body.error : undefined,
      );
      return response;
    },
    { preconnect: transport.preconnect },
  );
  return observed;
}
