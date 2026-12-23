import {
  DEFAULT_MODELS,
  DEFAULT_MODEL_SERVER,
  modelPrompt,
  type ModelAvailability,
  type ModelContext,
  type ModelFailure,
  type ModelImage,
  type ModelOutcome,
  type VisionModel,
} from './model.ts';

const MAX_OUTPUT_TOKENS = 600;
const DEFAULT_REQUEST_TIMEOUT_MS = 180_000;
const DEFAULT_LIST_TIMEOUT_MS = 15_000;

export function normalizeModelServer(value: string): string {
  const trimmed = value.trim();
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('Invalid LM Studio address. Use a loopback http address such as ' + DEFAULT_MODEL_SERVER + '.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('LM Studio address must use http on loopback, such as ' + DEFAULT_MODEL_SERVER + '.');
  }
  if (url.username || url.password) throw new Error('LM Studio address must not contain credentials.');
  if (url.search || url.hash) throw new Error('LM Studio address must not contain a query or fragment.');
  if (url.pathname !== '/' && url.pathname !== '') {
    throw new Error('LM Studio address must be a loopback base address without a path, such as ' + DEFAULT_MODEL_SERVER + '.');
  }
  const host = url.hostname.toLowerCase();
  const ipv4Loopback = /^127\.(?:\d{1,3})\.(?:\d{1,3})\.(?:\d{1,3})$/.test(host) && host.split('.').slice(1).every(part => Number(part) <= 255);
  const loopback = host === 'localhost' || host === '::1' || host === '[::1]' || ipv4Loopback;
  if (!loopback) {
    throw new Error('LM Studio address must be a loopback address (127.0.0.1, localhost or ::1); refusing "' + url.hostname + '".');
  }
  return url.origin;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function scrub(text: string, token: string | undefined): string {
  return token ? text.split(token).join('[redacted]') : text;
}

function authHeaders(token: string | undefined): Record<string, string> {
  return token ? { Authorization: 'Bearer ' + token } : {};
}

function errorDetail(text: string, token: string | undefined): string {
  try {
    const parsed: unknown = JSON.parse(text);
    if (isRecord(parsed) && isRecord(parsed.error)) {
      const type = typeof parsed.error.type === 'string' ? parsed.error.type : typeof parsed.error.code === 'string' ? parsed.error.code : '';
      const message = typeof parsed.error.message === 'string' ? parsed.error.message : '';
      const detail = [type, message].filter(Boolean).join(': ');
      if (detail) return scrub(detail, token).slice(0, 300);
    }
    if (isRecord(parsed) && typeof parsed.detail === 'string') return scrub(parsed.detail, token).slice(0, 300);
  } catch {
    /* fall through to plain text */
  }
  return scrub(text.trim(), token).slice(0, 300) || 'No error message.';
}

type HttpResult =
  | { ok: true; status: number; text: string }
  | { ok: false; kind: 'timeout' | 'redirect' | 'connection'; message: string };

async function requestText(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  token: string | undefined,
): Promise<HttpResult> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  try {
    const response = await fetch(url, { ...init, redirect: 'error', signal: controller.signal });
    const text = await response.text();
    return { ok: true, status: response.status, text };
  } catch (error) {
    if (timedOut || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))) {
      return { ok: false, kind: 'timeout', message: 'timed out after ' + Math.max(1, Math.round(timeoutMs / 1000)) + ' seconds' };
    }
    const errorMessage = error instanceof Error ? error.message : '';
    const causeMessage = error instanceof Error && 'cause' in error && error.cause instanceof Error ? error.cause.message : '';
    const combined = causeMessage + ' ' + errorMessage;
    if (/redirect/i.test(combined)) return { ok: false, kind: 'redirect', message: 'did not follow a redirect' };
    return { ok: false, kind: 'connection', message: scrub(causeMessage || errorMessage || 'connection failed', token) };
  } finally {
    clearTimeout(timer);
  }
}

function networkFailureOf(kind: 'timeout' | 'redirect' | 'connection', message: string): ModelFailure {
  if (kind === 'timeout') return { ok: false, kind: 'timeout', reason: 'LM Studio request timed out: ' + message + '.', fatal: true };
  if (kind === 'redirect') return { ok: false, kind: 'api_error', reason: 'LM Studio ' + message + '; redirects are not allowed.', fatal: true };
  return { ok: false, kind: 'connection', reason: 'LM Studio connection failed or was lost: ' + message + '.', fatal: true };
}

function httpFailure(status: number, text: string, token: string | undefined): ModelFailure {
  const detail = errorDetail(text, token);
  if (status === 401) {
    if (!token) {
      return {
        ok: false,
        kind: 'auth',
        reason: 'LM Studio requires an API token. Set LM_API_TOKEN (create a token in LM Studio Developer page > Server Settings > Manage Tokens). Nothing was sent.',
        fatal: true,
      };
    }
    return {
      ok: false,
      kind: 'auth',
      reason: 'LM Studio refused the API token (HTTP 401: ' + detail + '). Check LM_API_TOKEN and create a fresh token in LM Studio Developer page > Server Settings > Manage Tokens. Nothing was sent.',
      fatal: true,
    };
  }
  if (status === 403) return { ok: false, kind: 'permission', reason: 'LM Studio refused permission (HTTP 403: ' + detail + '). Check LM_API_TOKEN permissions in LM Studio Developer page > Server Settings > Manage Tokens.', fatal: true };
  if (status === 404) return { ok: false, kind: 'api_error', reason: 'LM Studio could not find the endpoint or model (HTTP 404: ' + detail + ').', fatal: true };
  if (status === 429) return { ok: false, kind: 'rate_limit', reason: 'LM Studio is busy or rate limited (HTTP 429: ' + detail + '). Stop and retry later.', fatal: true };
  if (status >= 500) return { ok: false, kind: 'server_error', reason: 'LM Studio server error (HTTP ' + status + ': ' + detail + ').', fatal: true };
  return { ok: false, kind: 'api_error', reason: 'LM Studio refused the request (HTTP ' + status + ': ' + detail + ').', fatal: true };
}

interface ModelEntry {
  key?: string;
  type?: string;
  capabilities?: { vision?: boolean };
  loaded?: string[];
}

function parseModelEntry(value: unknown): ModelEntry | undefined {
  if (!isRecord(value)) return undefined;
  let key = typeof value.key === 'string' && value.key ? value.key : typeof value.id === 'string' && value.id ? value.id : undefined;
  const loaded: string[] = [];
  if (Array.isArray(value.loaded_instances)) {
    for (const item of value.loaded_instances) {
      if (isRecord(item) && typeof item.id === 'string' && item.id) loaded.push(item.id);
    }
  }
  if (!key && loaded.length > 0) key = loaded[0];
  if (!key) return undefined;
  const capabilities = isRecord(value.capabilities) && typeof value.capabilities.vision === 'boolean'
    ? { vision: value.capabilities.vision }
    : undefined;
  return { key, type: typeof value.type === 'string' ? value.type : undefined, capabilities, loaded };
}

function modelMatches(entry: ModelEntry, requested: string): boolean {
  return entry.key === requested || (entry.loaded?.includes(requested) ?? false);
}

function isImageCapable(entry: ModelEntry, capabilityKnown: boolean): boolean {
  if (entry.type !== undefined && entry.type !== 'llm') return false;
  if (!capabilityKnown) return true;
  return entry.capabilities?.vision === true;
}

function modelListFailure(result: { kind: 'timeout' | 'redirect' | 'connection'; message: string }, baseURL: string): ModelAvailability {
  if (result.kind === 'timeout') {
    return { ok: false, reason: 'LM Studio did not answer at ' + baseURL + ': ' + result.message + '. Nothing was sent.' };
  }
  if (result.kind === 'redirect') {
    return { ok: false, reason: 'LM Studio at ' + baseURL + ' ' + result.message + '; redirects are not allowed. Nothing was sent.' };
  }
  return {
    ok: false,
    reason: 'LM Studio server is not reachable at ' + baseURL + '. Start LM Studio and its API server (Developer tab or "lms server start"), then try again. Nothing was sent.',
  };
}

async function listModels(baseURL: string, token: string | undefined, timeoutMs: number): Promise<{ ok: true; entries: ModelEntry[]; capabilityKnown: boolean } | { ok: false; reason: string }> {
  const primary = await requestText(baseURL + '/api/v1/models', { method: 'GET', headers: authHeaders(token) }, timeoutMs, token);
  if (!primary.ok) return { ok: false, reason: modelListFailure(primary, baseURL).reason! };
  if (primary.status === 401 || primary.status === 403 || primary.status === 429 || primary.status >= 500) {
    return { ok: false, reason: httpFailure(primary.status, primary.text, token).reason };
  }
  if (primary.status === 404 || primary.status === 405) {
    const fallback = await requestText(baseURL + '/v1/models', { method: 'GET', headers: authHeaders(token) }, timeoutMs, token);
    if (!fallback.ok) return { ok: false, reason: modelListFailure(fallback, baseURL).reason! };
    if (fallback.status === 401 || fallback.status === 403) return { ok: false, reason: httpFailure(fallback.status, fallback.text, token).reason };
    if (fallback.status < 200 || fallback.status >= 300) {
      return { ok: false, reason: 'LM Studio model list failed (HTTP ' + fallback.status + ': ' + errorDetail(fallback.text, token) + ').' };
    }
    try {
      const body: unknown = JSON.parse(fallback.text);
      if (!isRecord(body) || !Array.isArray(body.data)) return { ok: false, reason: 'LM Studio returned an invalid /v1/models response.' };
      const entries = body.data.map(item => (isRecord(item) && typeof item.id === 'string' ? parseModelEntry({ key: item.id, type: 'llm' }) : undefined)).filter((entry): entry is ModelEntry => !!entry);
      return { ok: true, entries, capabilityKnown: false };
    } catch {
      return { ok: false, reason: 'LM Studio returned invalid JSON from /v1/models.' };
    }
  }
  if (primary.status < 200 || primary.status >= 300) {
    return { ok: false, reason: httpFailure(primary.status, primary.text, token).reason };
  }
  try {
    const body: unknown = JSON.parse(primary.text);
    if (isRecord(body) && Array.isArray(body.models)) {
      const entries = body.models.map(parseModelEntry).filter((entry): entry is ModelEntry => !!entry);
      return { ok: true, entries, capabilityKnown: true };
    }
    if (isRecord(body) && Array.isArray(body.data)) {
      const entries = body.data.map(item => (isRecord(item) && typeof item.id === 'string' ? parseModelEntry({ key: item.id, type: 'llm' }) : undefined)).filter((entry): entry is ModelEntry => !!entry);
      return { ok: true, entries, capabilityKnown: false };
    }
    return { ok: false, reason: 'LM Studio returned an invalid /api/v1/models response.' };
  } catch {
    return { ok: false, reason: 'LM Studio returned invalid JSON from /api/v1/models.' };
  }
}

function stripThinking(content: string): string {
  return content.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '').trim();
}

function messageText(message: Record<string, unknown>): string | undefined {
  if (typeof message.content === 'string') return stripThinking(message.content);
  if (Array.isArray(message.content)) {
    const parts = message.content.flatMap(part => {
      if (!isRecord(part)) return [];
      const type = typeof part.type === 'string' ? part.type : '';
      if (type === 'reasoning' || type.includes('reasoning')) return [];
      if (type === 'text' && typeof part.text === 'string') return [part.text];
      return [];
    });
    return parts.length > 0 ? stripThinking(parts.join('')) : undefined;
  }
  return undefined;
}

function usageTokens(usage: unknown): { input: number; output: number } {
  if (!isRecord(usage)) return { input: 0, output: 0 };
  const input = typeof usage.prompt_tokens === 'number' ? usage.prompt_tokens : typeof usage.input_tokens === 'number' ? usage.input_tokens : 0;
  const output = typeof usage.completion_tokens === 'number' ? usage.completion_tokens : typeof usage.output_tokens === 'number' ? usage.output_tokens : 0;
  return { input, output };
}

export interface LmStudioOptions {
  baseURL?: string;
  model?: string;
  timeoutMs?: number;
  listTimeoutMs?: number;
}

export function createLmStudioModel(options: LmStudioOptions = {}): VisionModel {
  const baseURL = normalizeModelServer(options.baseURL ?? DEFAULT_MODEL_SERVER);
  const modelName = options.model ?? DEFAULT_MODELS.lmstudio;
  const timeoutMs = options.timeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
  const listTimeoutMs = options.listTimeoutMs ?? DEFAULT_LIST_TIMEOUT_MS;
  // LM Studio documents its REST/OpenAI token in LM_API_TOKEN; read it only from the environment.
  const token = process.env.LM_API_TOKEN?.trim() || undefined;
  return {
    async destination(): Promise<string> {
      return baseURL;
    },
    async checkModel(): Promise<ModelAvailability> {
      const listed = await listModels(baseURL, token, listTimeoutMs);
      if (!listed.ok) return { ok: false, reason: listed.reason };
      const visionModels = listed.entries
        .filter(entry => isImageCapable(entry, listed.capabilityKnown))
        .map(entry => entry.key!)
        .filter((key, index, all) => all.indexOf(key) === index);
      const matched = listed.entries.find(entry => modelMatches(entry, modelName));
      if (!matched) {
        return {
          ok: false,
          reason: 'LM Studio does not have the model "' + modelName + '" available. Choose an image-capable model from the list with --model, or make "' + modelName + '" available in LM Studio.',
          availableModels: visionModels,
          capabilityKnown: listed.capabilityKnown,
        };
      }
      if (!isImageCapable(matched, listed.capabilityKnown)) {
        return {
          ok: false,
          reason: 'LM Studio model "' + modelName + '" is available but cannot read images. Choose an image-capable model with --model.',
          availableModels: visionModels.filter(key => key !== modelName),
          capabilityKnown: listed.capabilityKnown,
        };
      }
      return { ok: true, availableModels: visionModels, capabilityKnown: listed.capabilityKnown };
    },
    async analyze(images: ModelImage[], context?: ModelContext): Promise<ModelOutcome> {
      const body = {
        model: modelName,
        messages: [
          {
            role: 'user',
            content: [
              ...images.map(image => ({
                type: 'image_url',
                image_url: { url: 'data:image/png;base64,' + Buffer.from(image.bytes).toString('base64') },
              })),
              { type: 'text', text: modelPrompt('lmstudio', context?.materialsIncomplete === true) },
            ],
          },
        ],
        temperature: 0,
        max_tokens: MAX_OUTPUT_TOKENS,
        stream: false,
        response_format: {
          type: 'json_schema',
          json_schema: {
            name: 'asset_tags',
            strict: true,
            schema: {
              type: 'object',
              properties: {
                tags: { type: 'array', items: { type: 'string', maxLength: 40 }, minItems: 1, maxItems: 12 },
                description: { type: 'string', maxLength: 400 },
                confidence: { type: 'number' },
              },
              required: ['tags', 'description', 'confidence'],
              additionalProperties: false,
            },
          },
        },
      };
      const response = await requestText(
        baseURL + '/v1/chat/completions',
        {
          method: 'POST',
          headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        },
        timeoutMs,
        token,
      );
      if (!response.ok) return networkFailureOf(response.kind, response.message);
      if (response.status < 200 || response.status >= 300) return httpFailure(response.status, response.text, token);
      let payload: unknown;
      try {
        payload = JSON.parse(response.text);
      } catch {
        return { ok: false, kind: 'malformed', reason: 'LM Studio returned invalid JSON.', fatal: false, retryable: true, model: modelName };
      }
      if (!isRecord(payload) || !Array.isArray(payload.choices) || payload.choices.length === 0 || !isRecord(payload.choices[0])) {
        return { ok: false, kind: 'malformed', reason: 'LM Studio returned no choices.', fatal: false, retryable: true, model: modelName };
      }
      const choice = payload.choices[0];
      const responseModel = typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : modelName;
      const usage = usageTokens(payload.usage);
      const extra = { model: responseModel, inputTokens: usage.input, outputTokens: usage.output };
      const finish = typeof choice.finish_reason === 'string' ? choice.finish_reason : '';
      if (finish === 'length') {
        return { ok: false, kind: 'max_tokens', reason: 'LM Studio output reached max_tokens and was cut off.', fatal: false, retryable: true, ...extra };
      }
      if (finish === 'content_filter') {
        return { ok: false, kind: 'refusal', reason: 'LM Studio refused the content.', fatal: false, ...extra };
      }
      if (finish && !['stop', 'eos', 'eosFound', 'end_turn'].includes(finish)) {
        return { ok: false, kind: 'unexpected_stop', reason: 'LM Studio stopped with finish_reason "' + finish + '".', fatal: false, retryable: true, ...extra };
      }
      if (!isRecord(choice.message)) {
        return { ok: false, kind: 'malformed', reason: 'LM Studio returned no message.', fatal: false, retryable: true, ...extra };
      }
      const content = messageText(choice.message);
      if (content === undefined || !content) {
        return { ok: false, kind: 'malformed', reason: 'LM Studio returned no message content.', fatal: false, retryable: true, ...extra };
      }
      let parsed: unknown;
      try {
        parsed = JSON.parse(content);
      } catch {
        return { ok: false, kind: 'malformed', reason: 'LM Studio returned malformed JSON in message content.', fatal: false, retryable: true, ...extra };
      }
      if (!isRecord(parsed)) {
        return { ok: false, kind: 'malformed', reason: 'LM Studio structured output was not a JSON object.', fatal: false, retryable: true, ...extra };
      }
      return {
        ok: true,
        tags: parsed.tags as string[],
        description: parsed.description as string,
        confidence: parsed.confidence as number,
        model: responseModel,
        inputTokens: usage.input,
        outputTokens: usage.output,
      };
    },
  };
}
