import { randomUUID } from 'node:crypto';
import { AgentClient, AgentClientError, asRecord, downloadEvidence, parseAgentAsset, parseAgentCapture, waitForCapture, type AgentAsset, type AgentCapture, type EvidenceImage } from '../../Server/examples/agent-client.ts';
import { normalizeTagList } from '../src/features/library/bulkTags.ts';
import { loadState, saveState, stateKey, type AutoTagState, type AutoTagStateEntry, type ValidatedTagResult } from './auto-tag-state.ts';
import { normalizeModelServer } from './lmstudio-adapter.ts';
import { RENDERER_VERSION } from '../src/viewer/rendererVersion.ts';
import { DEFAULT_DESTINATION, DEFAULT_MODELS, DEFAULT_MODEL_SERVER, formatSuggestionModel, OPUS_RETENTION_MODEL, PROVIDER_LABEL, PROVIDER_LABELS, type ModelContext, type ModelImage, type Provider, type VisionModel } from './model.ts';

const SUPPORTED = new Set(['obj', 'fbx', 'png', 'jpg', 'jpeg']);
const MODEL_EXTENSIONS = new Set(['obj', 'fbx']);

export function captureSupportsModelMaterials(job: Pick<AgentCapture, 'manifest'>, extension: string): boolean {
  if (!MODEL_EXTENSIONS.has(extension.toLowerCase())) return true;
  const version = job.manifest?.rendererVersion;
  return typeof version === 'string' && version === RENDERER_VERSION;
}

export function captureMaterialsIncomplete(job: Pick<AgentCapture, 'manifest'>): boolean {
  const warnings = job.manifest?.warnings;
  return Array.isArray(warnings) && warnings.includes('materialsIncomplete');
}

export interface AutoTagConfig {
  server: string;
  token: string;
  provider?: Provider;
  limit?: number;
  assetIds?: string[];
  model?: string;
  stateFile: string;
  dryRun?: boolean;
  consentSendImages?: boolean;
  destination?: string;
  createModel: (model: string) => VisionModel | Promise<VisionModel>;
  output?: (line: string) => void;
  pause?: (ms: number) => Promise<void>;
  capturePollMs?: number;
  captureMaxPolls?: number;
}

export interface AutoTagResult {
  exitCode: number;
  submitted: number;
  skipped: number;
  failed: number;
  inputTokens: number;
  outputTokens: number;
  fatalStop?: string;
  notInspected: number;
}

interface SelectedItem {
  asset: AgentAsset;
  label: string;
  annotationVersion: number;
  resetState: boolean;
  staleKeys: string[];
}

interface SkippedItem {
  name: string;
  reason: string;
}

function hasControlCharacter(value: string): boolean {
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 32 && code !== 9 && code !== 10) return true;
    if (code >= 127 && code <= 159) return true;
  }
  return false;
}

export function normalizeDestination(value: string): string {
  const trimmed = value.trim();
  return trimmed ? trimmed.replace(/\/+$/, '') : DEFAULT_DESTINATION;
}

export function validateModelOutput(outcome: {
  tags: string[];
  description: string;
  confidence: number;
}): { ok: true; validated: ValidatedTagResult } | { ok: false; reason: string } {
  if (!Number.isFinite(outcome.confidence) || outcome.confidence < 0 || outcome.confidence > 1) {
    return { ok: false, reason: 'Model confidence is outside the 0 to 1 range.' };
  }
  if (!Array.isArray(outcome.tags) || outcome.tags.some(tag => typeof tag !== 'string')) {
    return { ok: false, reason: 'Model tags are malformed.' };
  }
  const normalized = normalizeTagList(outcome.tags);
  if (normalized.error) return { ok: false, reason: 'Model tags failed validation: ' + normalized.error };
  const tags = normalized.tags ?? [];
  if (tags.length < 1 || tags.length > 32) return { ok: false, reason: 'Model must return between 1 and 32 tags.' };
  if (typeof outcome.description !== 'string') return { ok: false, reason: 'Model description is malformed.' };
  if ([...outcome.description].length > 4000) return { ok: false, reason: 'Model description exceeds the 4000 character limit.' };
  if (hasControlCharacter(outcome.description)) return { ok: false, reason: 'Model description contains invalid control characters.' };
  return { ok: true, validated: { tags, description: outcome.description, confidence: outcome.confidence } };
}

async function collectPendingSuggestions(client: AgentClient): Promise<Map<string, Set<string>>> {
  const pending = new Map<string, Set<string>>();
  for (let page = 1; ; page++) {
    const response = asRecord(await client.request('/api/v1/suggestions?status=pending&page=' + page + '&pageSize=100'));
    if (!Array.isArray(response.items)) throw new Error('Invalid suggestion page.');
    for (const item of response.items) {
      const record = asRecord(item);
      if (typeof record.assetId !== 'string' || typeof record.assetRevision !== 'string') throw new Error('Invalid pending suggestion.');
      const revisions = pending.get(record.assetId) ?? new Set<string>();
      revisions.add(record.assetRevision);
      pending.set(record.assetId, revisions);
    }
    if (response.items.length < 100) break;
  }
  return pending;
}

async function selectAssets(
  client: AgentClient,
  config: AutoTagConfig,
  state: AutoTagState,
  output: (line: string) => void,
  provider: Provider,
  modelName: string,
): Promise<{ selected: SelectedItem[]; skipped: SkippedItem[]; notInspected: number }> {
  const limit = Math.max(1, Math.min(100, config.limit ?? 10));
  const pending = await collectPendingSuggestions(client);
  const skipped: SkippedItem[] = [];
  const selectable: SelectedItem[] = [];
  let notInspected = 0;

  const inspect = async (candidate: { asset?: AgentAsset; missingId?: string; missingReason?: string }): Promise<boolean> => {
    if (!candidate.asset) {
      skipped.push({ name: candidate.missingId ?? 'unknown', reason: candidate.missingReason ?? 'Asset was not found.' });
      return false;
    }
    const asset = candidate.asset;
    const label = asset.name ?? asset.id;
    if (asset.archivedAt) {
      skipped.push({ name: label, reason: 'Asset is archived.' });
      return false;
    }
    if (!asset.available) {
      skipped.push({ name: label, reason: 'Asset is unavailable.' });
      return false;
    }
    const extension = (asset.extension ?? '').toLowerCase();
    if (!SUPPORTED.has(extension)) {
      skipped.push({ name: label, reason: 'Unsupported asset type: ' + (extension || 'unknown') + '.' });
      return false;
    }
    const annotation = await readAnnotation(client, asset.id);
    if (annotation.tags.length > 0) {
      skipped.push({ name: label, reason: 'Asset already has reviewed tags.' });
      return false;
    }
    if (pending.get(asset.id)?.has(asset.revision)) {
      skipped.push({ name: label, reason: 'A pending suggestion from this agent already exists for this revision.' });
      return false;
    }
    const key = stateKey(asset.id, asset.revision);
    const staleKeys: string[] = [];
    for (const [entryKey, entry] of Object.entries(state.entries)) {
      if (entryKey === key) {
        if (entry.expectedVersion !== annotation.version) staleKeys.push(entryKey);
      } else if (entry.assetId === asset.id) {
        staleKeys.push(entryKey);
      }
    }
    let resetState = staleKeys.length > 0;
    if (resetState) {
      const revisionChanged = staleKeys.some(entryKey => entryKey !== key);
      output(
        'Notice: ' +
          (revisionChanged ? 'revision' : 'annotation version') +
          ' changed since the saved state for ' +
          label +
          ' (' +
          asset.id +
          '); starting fresh for this asset.',
      );
    }
    const existing = state.entries[key];
    if (existing && !resetState && existing.suggestionId) {
      skipped.push({ name: label, reason: 'The state file already records suggestion ' + existing.suggestionId + ' for this revision.' });
      return false;
    }
    if (existing && !resetState && existing.captureId && MODEL_EXTENSIONS.has(extension)) {
      try {
        const job = parseAgentCapture(await client.request('/api/v1/captures/' + encodeURIComponent(existing.captureId)));
        if (job.status === 'succeeded' && !captureSupportsModelMaterials(job, extension)) {
          staleKeys.push(key);
          resetState = true;
          output(
            'Notice: saved capture for ' +
              label +
              ' was rendered by outdated renderer ' +
              (job.manifest?.rendererVersion ?? 'unknown') +
              ' without current material support; not reusing it. Starting fresh with a new capture for this asset.',
          );
        }
      } catch (error) {
        if (error instanceof AgentClientError && error.status === 404) {
          staleKeys.push(key);
          resetState = true;
          output('Notice: saved capture for ' + label + ' no longer exists; starting fresh for this asset.');
        } else {
          throw error;
        }
      }
    }
    if (existing && !resetState && existing.validated && !existing.suggestionId && existing.captureId) {
      const recordedProvider = existing.provider ?? state.provider ?? 'anthropic';
      const recordedModel = existing.requestedModel ?? existing.model;
      if (recordedProvider !== provider || recordedModel !== modelName) {
        staleKeys.push(key);
        resetState = true;
        output(
          'Notice: saved state for ' +
            label +
            ' was produced with provider ' +
            recordedProvider +
            ' and model ' +
            (recordedModel ?? 'unknown') +
            ', but this run uses provider ' +
            provider +
            ' and model ' +
            modelName +
            '; not reusing the old unsubmitted answer. Starting fresh for this asset.',
        );
      }
    }
    selectable.push({ asset, label, annotationVersion: annotation.version, resetState, staleKeys });
    return selectable.length >= limit;
  };

  if (config.assetIds && config.assetIds.length > 0) {
    const uniqueIds = [...new Set(config.assetIds)];
    for (let index = 0; index < uniqueIds.length; index++) {
      const id = uniqueIds[index];
      let candidate: { asset?: AgentAsset; missingId?: string; missingReason?: string };
      try {
        candidate = { asset: parseAgentAsset(await client.request('/api/v1/assets/' + encodeURIComponent(id))) };
      } catch (error) {
        if (error instanceof AgentClientError && error.status === 404) candidate = { missingId: id, missingReason: 'Asset not found.' };
        else throw error;
      }
      const stop = await inspect(candidate);
      if (stop) {
        notInspected = uniqueIds.length - index - 1;
        break;
      }
    }
  } else {
    let inspected = 0;
    let totalItems: number | undefined;
    outer: for (let page = 1; ; page++) {
      const response = asRecord(await client.request('/api/v1/assets?page=' + page + '&pageSize=100'));
      if (!Array.isArray(response.items)) throw new Error('Invalid asset page.');
      if (typeof response.totalItems === 'number') totalItems = response.totalItems;
      for (const item of response.items) {
        inspected++;
        const stop = await inspect({ asset: parseAgentAsset(item) });
        if (stop) {
          notInspected = totalItems === undefined ? 0 : Math.max(0, totalItems - inspected);
          break outer;
        }
      }
      if (response.items.length < 100) break;
    }
  }
  return { selected: selectable, skipped, notInspected };
}

async function readAnnotation(client: AgentClient, assetId: string): Promise<{ version: number; tags: string[] }> {
  const record = asRecord(await client.request('/api/v1/assets/' + encodeURIComponent(assetId) + '/annotations'));
  if (typeof record.version !== 'number' || !Array.isArray(record.tags)) throw new Error('Invalid annotation response.');
  return { version: record.version, tags: record.tags.filter((tag): tag is string => typeof tag === 'string') };
}

function maxImagesForItem(state: AutoTagState, item: SelectedItem): number {
  if (!item.resetState) {
    const entry = state.entries[stateKey(item.asset.id, item.asset.revision)];
    if (entry?.validated && !entry.suggestionId) return 0;
  }
  return item.asset.type === 'model' ? 4 : 1;
}

async function submitSuggestion(
  client: AgentClient,
  item: SelectedItem,
  entry: AutoTagStateEntry,
  modelName: string,
): Promise<{ ok: true; suggestionId: string } | { ok: false; reason: string; conflict: boolean }> {
  if (!entry.captureId || !entry.validated) return { ok: false, reason: 'Saved state is missing capture or validated output.', conflict: false };
  try {
    const response = asRecord(
      await client.request(
        '/api/v1/assets/' + encodeURIComponent(item.asset.id) + '/suggestions',
        'POST',
        {
          assetRevision: entry.assetRevision,
          expectedAnnotationVersion: entry.expectedVersion,
          captureIds: [entry.captureId],
          model: modelName,
          tags: entry.validated.tags,
          description: entry.validated.description,
          confidence: entry.validated.confidence,
        },
        entry.suggestionKey,
      ),
    );
    if (typeof response.id !== 'string' || response.status !== 'pending' || response.assetRevision !== entry.assetRevision) {
      return { ok: false, reason: 'Suggestion response was unexpected.', conflict: false };
    }
    return { ok: true, suggestionId: response.id };
  } catch (error) {
    if (error instanceof AgentClientError && error.status === 409) {
      return {
        ok: false,
        conflict: true,
        reason: 'Asset or annotation changed before submission; nothing was submitted. Run the tool again to start fresh for this asset.',
      };
    }
    if (error instanceof AgentClientError) {
      return { ok: false, reason: 'Suggestion was refused (' + error.status + (error.code ? ', ' + error.code : '') + '): ' + error.message, conflict: false };
    }
    return { ok: false, reason: error instanceof Error ? error.message : 'Suggestion submission failed.', conflict: false };
  }
}

async function analyzeWithSchemaRetry(
  model: VisionModel,
  images: ModelImage[],
  context: ModelContext,
): Promise<{ outcome: Awaited<ReturnType<VisionModel['analyze']>>; inputTokens: number; outputTokens: number }> {
  let outcome = await model.analyze(images, context);
  let inputTokens = outcome.inputTokens ?? 0;
  let outputTokens = outcome.outputTokens ?? 0;
  if (!outcome.ok && (outcome.kind === 'schema_enforcement_failed' || outcome.retryable === true)) {
    const second = await model.analyze(images, context);
    inputTokens += second.inputTokens ?? 0;
    outputTokens += second.outputTokens ?? 0;
    outcome = second;
  }
  return { outcome, inputTokens, outputTokens };
}

export async function runAutoTag(config: AutoTagConfig): Promise<AutoTagResult> {
  const output = config.output ?? (line => console.log(line));
  const provider: Provider = config.provider ?? 'lmstudio';
  if (provider !== 'lmstudio' && provider !== 'anthropic') {
    throw new Error('Unsupported provider "' + String(provider) + '". Use lmstudio or anthropic.');
  }
  const modelName = config.model ?? DEFAULT_MODELS[provider];
  const destination = provider === 'lmstudio'
    ? normalizeModelServer(config.destination ?? DEFAULT_MODEL_SERVER)
    : normalizeDestination(config.destination ?? DEFAULT_DESTINATION);
  const providerLabel = PROVIDER_LABELS[provider];
  const consecutiveLabel = provider === 'anthropic' ? 'Anthropic' : 'LM Studio';
  const client = new AgentClient(config.server, config.token, { pause: config.pause });
  const state = await loadState(config.stateFile, config.server);
  const { selected, skipped, notInspected } = await selectAssets(client, config, state, output, provider, modelName);
  let skippedCount = skipped.length;
  output('Selected assets:');
  if (selected.length === 0) output('  (none)');
  else for (const item of selected) output('  - ' + item.label + ' (' + item.asset.id + ') [' + item.asset.extension.toLowerCase() + ']');
  output('Skipped assets:');
  if (skipped.length === 0) output('  (none)');
  else for (const item of skipped) output('  - ' + item.name + ': ' + item.reason);
  output('Not inspected: ' + notInspected + ' assets.');
  const maxImages = selected.reduce((total, item) => total + maxImagesForItem(state, item), 0);
  output('');
  output('Before anything is sent:');
  output('Provider: ' + providerLabel);
  output('Destination: ' + destination);
  output('Model: ' + modelName);
  output('Assets: ' + selected.length);
  output('Maximum images: ' + maxImages);
  if (provider === 'lmstudio') {
    output('Rendered screenshots are sent to LM Studio at ' + destination + ' on this computer and to no cloud service from this tool.');
  } else {
    output('Rendered screenshots leave this computer and are sent to ' + PROVIDER_LABEL + ' at ' + destination + '.');
    if (modelName === OPUS_RETENTION_MODEL) output('Claude Opus 5.6 requires 30-day data retention.');
    else output('Data retention rules for ' + modelName + ' were not checked.');
  }
  output('Only rendered screenshots are sent to the model; asset names, paths, IDs and other identifying information are not sent.');
  const baseResult = { submitted: 0, skipped: skippedCount, failed: 0, inputTokens: 0, outputTokens: 0, notInspected };
  if (config.dryRun) {
    output('Dry run: nothing was sent; no captures were created and no model client was constructed.');
    return { ...baseResult, exitCode: 0 };
  }
  if (provider === 'anthropic' && !config.consentSendImages) {
    output('Refusing to send images without --consent-send-images. Nothing was sent.');
    return { ...baseResult, exitCode: 2 };
  }

  const needsModel = selected.some(item => {
    if (item.resetState) return true;
    const entry = state.entries[stateKey(item.asset.id, item.asset.revision)];
    return !(entry?.validated && !entry.suggestionId && entry.captureId);
  });
  let model: VisionModel | undefined;
  if (needsModel) {
    model = await Promise.resolve(config.createModel(modelName));
    if (provider === 'lmstudio') {
      if (model.checkModel) {
        let check;
        try {
          check = await model.checkModel();
        } catch (error) {
          const fatalStop = error instanceof Error ? error.message : 'LM Studio model check failed.';
          output('Stopped: ' + fatalStop + ' Nothing was sent.');
          return { ...baseResult, exitCode: 1, fatalStop };
        }
        if (!check.ok) {
          const fatalStop = check.reason ?? 'LM Studio model check failed.';
          output('Stopped: ' + fatalStop);
          if (check.availableModels !== undefined) {
            if (check.availableModels.length > 0) {
              output(check.capabilityKnown === false ? 'Available LM Studio models (image capability not reported by this server; use the exact --model value):' : 'Available LM Studio models that can read images (use the exact --model value):');
              for (const available of check.availableModels) output('  --model ' + available);
            } else {
              output('No image-capable models are available in LM Studio.');
            }
            output('This tool does not download or load models. Make a model available in LM Studio yourself, for example: lms get ' + modelName + ' and lms load ' + modelName + '.');
          }
          return { ...baseResult, exitCode: 1, fatalStop };
        }
      }
    } else if (model.checkCredentials && !(await model.checkCredentials())) {
      output('No Anthropic credential was found. Sign in with "ant auth login" or set ANTHROPIC_API_KEY. Nothing was sent.');
      return { ...baseResult, exitCode: 1 };
    }
    if (model.destination) {
      const actualDestination = normalizeDestination(await model.destination());
      if (actualDestination !== destination) {
        const fatalStop = 'destination mismatch: summary announced ' + destination + ', but the model client resolves to ' + actualDestination + '.';
        output('Stopped: ' + fatalStop + ' No captures were created and nothing was sent.');
        return { ...baseResult, exitCode: 1, fatalStop };
      }
    }
  }
  state.provider = provider;
  state.model = modelName;

  let submitted = 0;
  let failed = 0;
  let inputTokens = 0;
  let outputTokens = 0;
  let fatalStop: string | undefined = undefined;
  let consecutiveServerErrors = 0;
  const failureReasons: string[] = [];
  for (let itemIndex = 0; itemIndex < selected.length; itemIndex++) {
    const item = selected[itemIndex];
    if (fatalStop) {
      output('Not processed: ' + item.label + ' (' + item.asset.id + '): run stopped.');
      skippedCount++;
      continue;
    }
    const itemStarted = Date.now();
    const elapsedSeconds = () => ((Date.now() - itemStarted) / 1000).toFixed(1);
    const fail = (reason: string) => {
      failed++;
      failureReasons.push(reason);
      output('Failed ' + item.label + ': ' + reason + ' (' + elapsedSeconds() + ' s)');
    };
    output('Processing ' + item.label + ' (' + (itemIndex + 1) + '/' + selected.length + ')...');
    const key = stateKey(item.asset.id, item.asset.revision);
    if (item.resetState) {
      for (const staleKey of item.staleKeys) delete state.entries[staleKey];
    }
    let entry = item.resetState ? undefined : state.entries[key];
    if (entry?.validated && !entry.suggestionId && entry.captureId && !item.resetState) {
      try {
        const currentAsset = parseAgentAsset(await client.request('/api/v1/assets/' + encodeURIComponent(item.asset.id)));
        const currentAnnotation = await readAnnotation(client, item.asset.id);
        if (currentAsset.revision !== entry.assetRevision || currentAnnotation.version !== entry.expectedVersion) {
          const reason = 'asset revision or annotation version changed since the saved result; nothing submitted. Run the tool again to start fresh for this asset.';
          fail(reason);
          delete state.entries[key];
          await saveState(config.stateFile, state);
          continue;
        }
      } catch (error) {
        fail(error instanceof Error ? error.message : 'Could not verify the saved result.');
        continue;
      }
      if (entry.materialsIncomplete) output('Capture warning for ' + item.label + ': materialsIncomplete; colours and materials are not shown and must not be tagged.');
      output('Suggested tags for ' + item.label + ' in ' + elapsedSeconds() + 's (saved answer): ' + entry.validated.tags.join(', '));
      const submission = await submitSuggestion(client, item, entry, formatSuggestionModel(provider, entry.model ?? modelName));
      if (submission.ok) {
        entry.provider = provider;
        entry.requestedModel = modelName;
        entry.suggestionId = submission.suggestionId;
        await saveState(config.stateFile, state);
        submitted++;
        output('Submitted suggestion for ' + item.label + ' (' + elapsedSeconds() + ' s).');
      } else {
        if (submission.conflict) {
          delete state.entries[key];
          await saveState(config.stateFile, state);
        }
        fail(submission.reason);
      }
      continue;
    }
    if (!entry) {
      entry = {
        assetId: item.asset.id,
        assetRevision: item.asset.revision,
        expectedVersion: item.annotationVersion,
        captureKey: randomUUID(),
        suggestionKey: randomUUID(),
        provider,
        requestedModel: modelName,
      };
      state.entries[key] = entry;
      await saveState(config.stateFile, state);
    } else if (item.resetState) {
      entry = {
        assetId: item.asset.id,
        assetRevision: item.asset.revision,
        expectedVersion: item.annotationVersion,
        captureKey: randomUUID(),
        suggestionKey: randomUUID(),
        provider,
        requestedModel: modelName,
      };
      state.entries[key] = entry;
      await saveState(config.stateFile, state);
    }

    let job: AgentCapture | undefined;
    try {
      if (entry.captureId) {
        try {
          job = parseAgentCapture(await client.request('/api/v1/captures/' + encodeURIComponent(entry.captureId)));
        } catch (error) {
          if (error instanceof AgentClientError && error.status === 404) {
            delete entry.captureId;
            await saveState(config.stateFile, state);
          } else {
            throw error;
          }
        }
      }
      if (!job) {
        const preset = item.asset.type === 'model' ? 'model-v1' : 'image-v1';
        job = parseAgentCapture(
          await client.request(
            '/api/v1/assets/' + encodeURIComponent(item.asset.id) + '/captures',
            'POST',
            { assetRevision: item.asset.revision, preset },
            entry.captureKey,
          ),
        );
        entry.captureId = job.id;
        await saveState(config.stateFile, state);
      }
      job = await waitForCapture(client, job.id, {
        maxPolls: config.captureMaxPolls ?? 720,
        pollIntervalMs: config.capturePollMs ?? 3000,
        pause: config.pause,
      });
    } catch (error) {
      if (error instanceof AgentClientError && error.status === 409) {
        fail('asset or annotation changed before capture; nothing submitted. Run the tool again to start fresh.');
        delete state.entries[key];
        await saveState(config.stateFile, state);
        continue;
      }
      fail(error instanceof Error ? error.message : 'Capture request failed.');
      continue;
    }
    if (job.status !== 'succeeded' || !job.manifest || job.assetRevision !== item.asset.revision) {
      if (job.status === 'failed' || job.status === 'canceled') {
        delete entry.captureId;
        entry.captureKey = randomUUID();
        await saveState(config.stateFile, state);
      } else if (job.assetRevision !== entry.assetRevision) {
        delete state.entries[key];
        await saveState(config.stateFile, state);
      }
      fail(
        'capture ' +
          (job.assetRevision !== item.asset.revision ? 'became stale' : 'did not succeed') +
          (job.errorCode ? ' (' + job.errorCode + ')' : '') +
          '.',
      );
      continue;
    }
    if (!captureSupportsModelMaterials(job, item.asset.extension)) {
      const outdated = job.manifest?.rendererVersion ?? 'unknown';
      delete entry.captureId;
      entry.captureKey = randomUUID();
      await saveState(config.stateFile, state);
      fail('capture was rendered by outdated renderer ' + outdated + ' without current material support; update the capture worker and rerun. Nothing was sent.');
      continue;
    }
    const materialsIncomplete = captureMaterialsIncomplete(job);
    entry.materialsIncomplete = materialsIncomplete;
    await saveState(config.stateFile, state);
    if (materialsIncomplete) {
      output('Capture warning for ' + item.label + ': materialsIncomplete; colours and materials are not shown and must not be tagged.');
    }
    let images: EvidenceImage[];
    try {
      images = await downloadEvidence(client, job.id, job.manifest);
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Evidence verification failed.');
      continue;
    }
    if (!model) throw new Error('Model client was not initialised.');
    let result: Awaited<ReturnType<typeof analyzeWithSchemaRetry>>;
    try {
      result = await analyzeWithSchemaRetry(model, images.map(image => ({ bytes: image.bytes })), { materialsIncomplete });
    } catch (error) {
      fail(error instanceof Error ? error.message : 'Model request failed.');
      continue;
    }
    inputTokens += result.inputTokens;
    outputTokens += result.outputTokens;
    const outcome = result.outcome;
    if (!outcome.ok) {
      failed++;
      failureReasons.push(outcome.reason);
      output('Failed ' + item.label + ': ' + outcome.reason + ' (' + elapsedSeconds() + ' s)');
      if (outcome.kind === 'server_error' && !outcome.fatal) {
        consecutiveServerErrors++;
        if (consecutiveServerErrors >= 2) {
          fatalStop = 'Two consecutive ' + consecutiveLabel + ' server errors. Last: ' + outcome.reason;
          output('Stopped: ' + fatalStop);
        }
      } else {
        consecutiveServerErrors = 0;
        if (outcome.fatal) {
          fatalStop = outcome.reason;
          output('Stopped: ' + outcome.reason);
        }
      }
      continue;
    }
    consecutiveServerErrors = 0;
    const validation = validateModelOutput(outcome);
    if (!validation.ok) {
      fail(validation.reason);
      continue;
    }
    entry.validated = validation.validated;
    entry.provider = provider;
    entry.requestedModel = modelName;
    entry.model = outcome.model;
    entry.inputTokens = outcome.inputTokens;
    entry.outputTokens = outcome.outputTokens;
    await saveState(config.stateFile, state);
    output('Suggested tags for ' + item.label + ' in ' + elapsedSeconds() + 's: ' + validation.validated.tags.join(', '));
    const submission = await submitSuggestion(client, item, entry, formatSuggestionModel(provider, outcome.model));
    if (submission.ok) {
      entry.suggestionId = submission.suggestionId;
      await saveState(config.stateFile, state);
      submitted++;
      output('Submitted suggestion for ' + item.label + ' (' + elapsedSeconds() + ' s).');
    } else {
      if (submission.conflict) {
        delete state.entries[key];
        await saveState(config.stateFile, state);
      }
      fail(submission.reason);
    }
  }

  output('');
  output('Submitted: ' + submitted);
  output('Skipped: ' + skippedCount);
  output('Failed: ' + failed);
  output('Input tokens: ' + inputTokens);
  output('Output tokens: ' + outputTokens);
  if (provider === 'anthropic') {
    output('See Anthropic pricing (prices change): https://platform.claude.com/docs/en/about-claude/pricing');
  }
  if (failed > 0) {
    const counts = new Map<string, number>();
    for (const reason of failureReasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    let commonReason = '';
    let commonCount = 0;
    for (const [reason, count] of counts) {
      if (count > commonCount) {
        commonReason = reason;
        commonCount = count;
      }
    }
    if (commonReason && (commonCount === selected.length || commonCount * 2 > selected.length)) {
      output((commonCount === selected.length ? 'All' : 'Most') + ' selected assets failed for the same reason: ' + commonReason + ' Try another model or check the reason above.');
    }
  }
  const exitCode = fatalStop || failed > 0 ? 1 : 0;
  return { exitCode, submitted, skipped: skippedCount, failed, inputTokens, outputTokens, fatalStop, notInspected };
}
