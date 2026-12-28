import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { validateAgentConnection } from '../../Server/examples/agent-client.ts';
import { createAnthropicModel } from './anthropic-adapter.ts';
import { normalizeModelServer, createLmStudioModel } from './lmstudio-adapter.ts';
import { normalizeDestination, runAutoTag } from './auto-tag-core.ts';
import { DEFAULT_DESTINATION, DEFAULT_MODELS, DEFAULT_MODEL_SERVER } from './model.ts';

const USAGE = `Usage: npm run auto-tag -- --server ORIGIN --token-file PATH [options]

Options:
  --server ORIGIN           Exact loopback origin, e.g. http://127.0.0.1:8787
  --token-file PATH         Agent token file created by the local service
  --provider NAME           lmstudio (default, local) or anthropic
  --model-server URL        LM Studio base URL (default ${DEFAULT_MODEL_SERVER}; loopback only)
  --limit N                 Maximum assets to select (default 10, max 100)
  --asset ID                Restrict selection to an asset id (repeatable)
  --model NAME              Model to request (default ${DEFAULT_MODELS.lmstudio} for lmstudio, ${DEFAULT_MODELS.anthropic} for anthropic)
  --state-file PATH         Resumable state file for this server (default Admin/.auto-tag/state.json)
  --dry-run                 Print selection and summary, send nothing, create no captures
  --consent-send-images     Required for anthropic; not required for lmstudio
  --help                    Show this help

LM Studio is the default provider. Images are sent to LM Studio at the model-server address
on this computer and to no cloud service from this tool; LM Link may route them to a linked
device configured in LM Studio (see Admin/README.md). If LM Studio requires an API token, set
LM_API_TOKEN from Developer page > Server Settings > Manage Tokens; it is sent only to the
loopback address shown in the summary and never printed. No consent flag or retention notice is
needed for lmstudio. If the model is unavailable, the tool stops before captures and lists
available image-capable models with the exact --model values; it never runs lms to download or
load models.
For Anthropic use --provider anthropic --consent-send-images. The destination defaults to
https://api.anthropic.com unless ANTHROPIC_BASE_URL or the resolved credential profile
overrides it; the summary shows it and the tool stops before sending if the client resolves
elsewhere. Claude Opus 5.6 requires 30-day data retention; other models say their retention
rules were not checked. Consent is never remembered and tokens are never printed.`;

function defaultStateFile(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '.auto-tag', 'state.json');
}

function redact(message: string, secrets: Array<string | undefined>): string {
  let output = message;
  for (const secret of secrets) {
    const value = secret?.trim();
    if (value) output = output.split(value).join('[redacted]');
  }
  return output;
}

async function main(): Promise<void> {
  let values: {
    server?: string;
    'token-file'?: string;
    provider?: string;
    'model-server'?: string;
    limit?: string;
    asset?: string[];
    model?: string;
    'state-file'?: string;
    'dry-run'?: boolean;
    'consent-send-images'?: boolean;
    help?: boolean;
  };
  try {
    ({ values } = parseArgs({
      options: {
        server: { type: 'string' },
        'token-file': { type: 'string' },
        provider: { type: 'string' },
        'model-server': { type: 'string' },
        limit: { type: 'string' },
        asset: { type: 'string', multiple: true },
        model: { type: 'string' },
        'state-file': { type: 'string' },
        'dry-run': { type: 'boolean' },
        'consent-send-images': { type: 'boolean' },
        help: { type: 'boolean' },
      },
    }));
  } catch (error) {
    console.error(error instanceof Error ? error.message : 'Invalid options.');
    console.error(USAGE);
    process.exitCode = 1;
    return;
  }
  if (values.help) {
    console.log(USAGE);
    return;
  }
  let token: string | undefined;
  try {
    if (!values.server || !values['token-file']) throw new Error('Use --server ORIGIN --token-file PATH (or --help).');
    const limit = values.limit === undefined ? 10 : Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new Error('--limit must be an integer from 1 to 100.');
    const providerValue = values.provider ?? 'lmstudio';
    if (providerValue !== 'lmstudio' && providerValue !== 'anthropic') {
      throw new Error('--provider must be lmstudio or anthropic.');
    }
    const provider = providerValue;
    const model = values.model ?? DEFAULT_MODELS[provider];
    let destination: string;
    let modelServer: string | undefined;
    if (provider === 'lmstudio') {
      modelServer = normalizeModelServer(values['model-server'] ?? DEFAULT_MODEL_SERVER);
      destination = modelServer;
    } else {
      if (values['model-server'] !== undefined) throw new Error('--model-server is only valid with --provider lmstudio. Use ANTHROPIC_BASE_URL for Anthropic.');
      destination = normalizeDestination(process.env.ANTHROPIC_BASE_URL?.trim() || DEFAULT_DESTINATION);
    }
    token = (await readFile(values['token-file'], 'utf8')).trim();
    validateAgentConnection(values.server, token);
    const stateFile = values['state-file'] ? resolve(values['state-file']) : defaultStateFile();
    const result = await runAutoTag({
      server: values.server,
      token,
      provider,
      limit,
      assetIds: values.asset,
      model,
      destination,
      stateFile,
      dryRun: Boolean(values['dry-run']),
      consentSendImages: Boolean(values['consent-send-images']),
      createModel: modelName => provider === 'lmstudio'
        ? createLmStudioModel({ model: modelName, baseURL: modelServer })
        : createAnthropicModel({ model: modelName }),
    });
    process.exitCode = result.exitCode;
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : 'Auto-tag failed.', [
      token,
      process.env.LM_API_TOKEN,
      process.env.ANTHROPIC_API_KEY,
      process.env.ANTHROPIC_AUTH_TOKEN,
    ]));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
