import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { validateAgentConnection } from '../../Server/examples/agent-client.ts';
import { createAnthropicModel } from './anthropic-adapter.ts';
import { normalizeDestination, runAutoTag } from './auto-tag-core.ts';
import { DEFAULT_DESTINATION, DEFAULT_MODEL } from './model.ts';

const USAGE = `Usage: npm run auto-tag -- --server ORIGIN --token-file PATH [options]

Options:
  --server ORIGIN           Exact loopback origin, e.g. http://127.0.0.1:8787
  --token-file PATH         Agent token file created by the local service
  --limit N                 Maximum assets to select (default 10, max 100)
  --asset ID                Restrict selection to an asset id (repeatable)
  --model NAME              Model name to request (default ${DEFAULT_MODEL})
  --state-file PATH         Resumable state file for this server (default Admin/.auto-tag/state.json)
  --dry-run                 Print selection and summary, send nothing, create no captures
  --consent-send-images     Explicitly allow rendered screenshots to leave this computer
  --help                    Show this help

Auto-tagging sends rendered screenshots to Anthropic API through the model above. The
destination defaults to https://api.anthropic.com unless ANTHROPIC_BASE_URL or the resolved
credential profile overrides it; the printed summary shows it and the tool stops before
sending if the client resolves elsewhere. It never sends asset names, paths, IDs or other
identifying information. Claude Opus 5.6 requires 30-day data retention; retention rules for
other models were not checked. Consent is never remembered.`;

function defaultStateFile(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', '.auto-tag', 'state.json');
}

function redact(message: string, token: string | undefined): string {
  return token ? message.split(token).join('[redacted]') : message;
}

async function main(): Promise<void> {
  let values: {
    server?: string;
    'token-file'?: string;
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
    token = (await readFile(values['token-file'], 'utf8')).trim();
    validateAgentConnection(values.server, token);
    const stateFile = values['state-file'] ? resolve(values['state-file']) : defaultStateFile();
    const destination = normalizeDestination(process.env.ANTHROPIC_BASE_URL?.trim() || DEFAULT_DESTINATION);
    const result = await runAutoTag({
      server: values.server,
      token,
      limit,
      assetIds: values.asset,
      model: values.model ?? DEFAULT_MODEL,
      destination,
      stateFile,
      dryRun: Boolean(values['dry-run']),
      consentSendImages: Boolean(values['consent-send-images']),
      createModel: model => createAnthropicModel({ model }),
    });
    process.exitCode = result.exitCode;
  } catch (error) {
    console.error(redact(error instanceof Error ? error.message : 'Auto-tag failed.', token));
    process.exitCode = 1;
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  void main();
}
