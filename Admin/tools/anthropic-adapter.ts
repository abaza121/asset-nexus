import Anthropic, {
  APIConnectionError,
  APIError,
  AnthropicError,
  AuthenticationError,
  CredentialsError,
  PaymentRequiredError,
  PermissionDeniedError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { DEFAULT_MODEL, MODEL_PROMPT, type ModelImage, type ModelOutcome, type VisionModel } from './model.ts';

const outputSchema = z.object({
  tags: z.array(z.string()),
  description: z.string(),
  confidence: z.number().min(0).max(1),
});
type ParsedTagOutput = z.infer<typeof outputSchema>;
type SafeParsed = { ok: true; value: ParsedTagOutput } | { ok: false; error: string };

const sdkFormat = betaZodOutputFormat(outputSchema);
const safeFormat = {
  type: 'json_schema' as const,
  schema: sdkFormat.schema,
  parse(content: string): SafeParsed {
    try {
      return { ok: true, value: sdkFormat.parse(content) };
    } catch {
      return { ok: false, error: 'Invalid structured output.' };
    }
  },
};

export interface AnthropicAdapterOptions {
  baseURL?: string;
}

function failure(
  kind: Extract<ModelOutcome, { ok: false }>['kind'],
  reason: string,
  fatal: boolean,
  extra: Partial<Extract<ModelOutcome, { ok: false }>> = {},
): ModelOutcome {
  return { ok: false, kind, reason, fatal, ...extra };
}

export function createAnthropicModel(options: AnthropicAdapterOptions = {}): VisionModel {
  const client = options.baseURL ? new Anthropic({ baseURL: options.baseURL }) : new Anthropic();
  return {
    async checkCredentials(): Promise<boolean> {
      if (client.apiKey || client.authToken || client.credentials) return true;
      for (let attempt = 0; attempt < 20; attempt++) {
        await nextTurn();
        if (client.apiKey || client.authToken || client.credentials) return true;
      }
      return false;
    },
    async analyze(images: ModelImage[]): Promise<ModelOutcome> {
      try {
        const message = await client.beta.messages.parse({
          model: DEFAULT_MODEL,
          max_tokens: 16000,
          betas: ['server-side-fallback-2026-07-01' as const],
          fallbacks: 'default' as const,
          output_config: {
            effort: 'low' as const,
            format: safeFormat as unknown as ReturnType<typeof betaZodOutputFormat>,
          },
          messages: [
            {
              role: 'user' as const,
              content: [
                ...images.map(image => ({
                  type: 'image' as const,
                  source: {
                    type: 'base64' as const,
                    media_type: 'image/png' as const,
                    data: Buffer.from(image.bytes).toString('base64'),
                  },
                })),
                { type: 'text' as const, text: MODEL_PROMPT },
              ],
            },
          ],
        });
        const inputTokens = message.usage?.input_tokens ?? 0;
        const outputTokens = message.usage?.output_tokens ?? 0;
        const model = message.model ?? DEFAULT_MODEL;
        const extra = { model, inputTokens, outputTokens };
        if (message.stop_reason === 'refusal') return failure('refusal', 'The model refused this image.', false, extra);
        if (message.stop_reason === 'max_tokens') return failure('max_tokens', 'The model output reached max_tokens and was cut off.', false, extra);
        if (message.stop_reason === 'schema_enforcement_failed') {
          return failure('schema_enforcement_failed', 'The model output failed schema enforcement.', false, { ...extra, retryableSchema: true });
        }
        if (message.stop_reason !== 'end_turn') {
          return failure('unexpected_stop', 'The model stopped with ' + String(message.stop_reason ?? 'no reason') + '.', false, extra);
        }
        const parsed = message.parsed_output as unknown;
        if (!parsed || typeof parsed !== 'object') {
          return failure('malformed', 'The model returned no structured output.', false, extra);
        }
        const safe = parsed as SafeParsed;
        if (!safe.ok) return failure('malformed', 'The model returned malformed structured output.', false, extra);
        return {
          ok: true,
          tags: safe.value.tags,
          description: safe.value.description,
          confidence: safe.value.confidence,
          model,
          inputTokens,
          outputTokens,
        };
      } catch (error) {
        if (error instanceof AuthenticationError) {
          return failure('auth', 'Anthropic authentication failed. Check the configured credential and rerun.', true);
        }
        if (error instanceof PermissionDeniedError) {
          return failure('permission', 'Anthropic permission was denied for this credential. Check access and rerun.', true);
        }
        if (error instanceof PaymentRequiredError) {
          return failure('billing', 'Anthropic billing is unavailable for this credential. Check billing and rerun.', true);
        }
        if (error instanceof RateLimitError) {
          return failure('rate_limit', 'The Anthropic rate limit remained after SDK retries. Rerun the tool to continue where it stopped.', true);
        }
        if (error instanceof CredentialsError) {
          return failure('credentials', 'No Anthropic credential was found. Sign in with "ant auth login" or set ANTHROPIC_API_KEY.', true);
        }
        if (error instanceof AnthropicError && /Failed to parse structured output/i.test(error.message)) {
          return failure('malformed', 'The model returned malformed structured output.', false, { model: DEFAULT_MODEL });
        }
        if (error instanceof APIConnectionError) {
          return failure('api_error', 'The Anthropic request could not be completed after SDK retries.', false, { model: DEFAULT_MODEL });
        }
        if (error instanceof APIError) {
          return failure('api_error', 'The Anthropic API request failed' + (error.status ? ' (' + error.status + ')' : '') + '.', false, { model: DEFAULT_MODEL });
        }
        return failure('api_error', 'The model request failed.', false, { model: DEFAULT_MODEL });
      }
    },
  };
}
