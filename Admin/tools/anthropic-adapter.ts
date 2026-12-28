import Anthropic, {
  APIConnectionError,
  APIConnectionTimeoutError,
  APIError,
  AnthropicError,
  AuthenticationError,
  BadRequestError,
  CredentialsError,
  InternalServerError,
  NotFoundError,
  PaymentRequiredError,
  PermissionDeniedError,
  RateLimitError,
} from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import * as z from 'zod/v4';
import { DEFAULT_MODEL, modelPrompt, type ModelContext, type ModelImage, type ModelOutcome, type VisionModel } from './model.ts';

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

interface InternalAuthState {
  resolution?: Promise<void> | null;
  error?: unknown;
  provider?: unknown;
}

export interface AnthropicAdapterOptions {
  baseURL?: string;
  model?: string;
}

function failure(
  kind: Extract<ModelOutcome, { ok: false }>['kind'],
  reason: string,
  fatal: boolean,
  extra: Partial<Extract<ModelOutcome, { ok: false }>> = {},
): ModelOutcome {
  return { ok: false, kind, reason, fatal, ...extra };
}

function apiErrorText(error: APIError): string {
  const status = error.status ?? 'unknown';
  const type = error.type ?? 'api_error';
  const message = error.apiMessage ?? 'No API message.';
  return 'Anthropic API error (' + status + ', ' + type + '): ' + message;
}

export function createAnthropicModel(options: AnthropicAdapterOptions = {}): VisionModel {
  const client = options.baseURL ? new Anthropic({ baseURL: options.baseURL }) : new Anthropic();
  const modelName = options.model ?? DEFAULT_MODEL;
  const internal = client as unknown as { _authState?: InternalAuthState };
  const resolveAuth = async (): Promise<boolean> => {
    const auth = internal._authState;
    try {
      if (auth?.resolution) await auth.resolution;
    } catch {
      return false;
    }
    if (auth?.error) return false;
    return !!(client.apiKey || client.authToken || client.credentials || auth?.provider);
  };
  return {
    async checkCredentials(): Promise<boolean> {
      return await resolveAuth();
    },
    async destination(): Promise<string> {
      await resolveAuth();
      return client.baseURL;
    },
    async analyze(images: ModelImage[], context?: ModelContext): Promise<ModelOutcome> {
      try {
        const message = await client.beta.messages.parse({
          model: modelName,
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
                { type: 'text' as const, text: modelPrompt('anthropic', context?.materialsIncomplete === true) },
              ],
            },
          ],
        });
        const inputTokens = message.usage?.input_tokens ?? 0;
        const outputTokens = message.usage?.output_tokens ?? 0;
        const model = message.model ?? modelName;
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
        if (error instanceof CredentialsError) {
          return failure('credentials', 'No Anthropic credential was found. Sign in with "ant auth login" or set ANTHROPIC_API_KEY.', true);
        }
        if (error instanceof AuthenticationError) {
          return failure('auth', 'Anthropic authentication failed: ' + apiErrorText(error), true);
        }
        if (error instanceof PermissionDeniedError) {
          return failure('permission', 'Anthropic permission was denied: ' + apiErrorText(error), true);
        }
        if (error instanceof PaymentRequiredError) {
          return failure('billing', 'Anthropic billing is unavailable: ' + apiErrorText(error), true);
        }
        if (error instanceof RateLimitError) {
          return failure('rate_limit', 'The Anthropic rate limit remained after SDK retries: ' + apiErrorText(error) + ' Rerun the tool to continue where it stopped.', true);
        }
        if (error instanceof BadRequestError || error instanceof NotFoundError) {
          return failure('api_error', apiErrorText(error) + ' Stopping because this error would repeat for every asset.', true);
        }
        if (error instanceof APIConnectionTimeoutError) {
          return failure('api_error', 'The Anthropic connection timed out after SDK retries. Stopping because this error would repeat for every asset.', true);
        }
        if (error instanceof APIConnectionError) {
          return failure('api_error', 'The Anthropic connection failed after SDK retries. Stopping because this error would repeat for every asset.', true);
        }
        if (error instanceof InternalServerError) {
          return failure('server_error', apiErrorText(error), false);
        }
        if (error instanceof AnthropicError && /Failed to parse structured output/i.test(error.message)) {
          return failure('malformed', 'The model returned malformed structured output.', false, { model: modelName });
        }
        if (error instanceof APIError) {
          if (typeof error.status === 'number' && error.status >= 500) return failure('server_error', apiErrorText(error), false);
          return failure('api_error', apiErrorText(error) + ' Stopping because this error would repeat for every asset.', true);
        }
        return failure('api_error', 'The model request failed.', false, { model: modelName });
      }
    },
  };
}
