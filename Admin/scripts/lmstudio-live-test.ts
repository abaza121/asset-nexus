import { spawn, type ChildProcess } from 'node:child_process';
import { copyFile, mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PNG } from 'pngjs';
import { startService, type Service } from '../e2e/fixture.ts';
import { startWorker } from '../e2e/agent-fixture.ts';

const ADMIN_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WORKSPACE_ROOT = resolve(ADMIN_ROOT, '..');
const DEPENDENCY_FIXTURES = resolve(WORKSPACE_ROOT, 'Package/Samples~/HostedCatalog/Dependencies');

const USAGE = `Usage: node --import ./Admin/node_modules/tsx/dist/loader.mjs Admin/scripts/lmstudio-live-test.ts [options]

Runs the opt-in auto-tagger against a fresh disposable library with 6 varied assets
(textured repository crate OBJ with MTL and diffuse texture, FBX, images and a generated
pyramid OBJ). Start LM Studio, load an image-capable
model and start its local API server first; this script never starts LM Studio or runs lms.

Options:
  --model NAME          LM Studio model identifier (default qwen/qwen3-vl-4b)
  --model-server URL    LM Studio loopback base URL (default http://127.0.0.1:1234)
  --help                Show this help

Output includes selected/skipped assets, then the suggested tags and elapsed time for
each asset. Tokens are read from temporary files and never printed.`;

function solidPng(width: number, height: number, rgb: [number, number, number]): Buffer {
  const png = new PNG({ width, height });
  for (let i = 0; i < png.data.length; i += 4) {
    png.data[i] = rgb[0];
    png.data[i + 1] = rgb[1];
    png.data[i + 2] = rgb[2];
    png.data[i + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function main(): Promise<void> {
  let values: { model?: string; 'model-server'?: string; help?: boolean };
  try {
    ({ values } = parseArgs({
      options: {
        model: { type: 'string' },
        'model-server': { type: 'string' },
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
  let service: Service | undefined;
  let worker: ChildProcess | undefined;
  let child: ChildProcess | undefined;
  const cleanup = async () => {
    if (child && child.exitCode === null && child.signalCode === null) child.kill();
    if (worker && worker.exitCode === null && worker.signalCode === null) {
      await new Promise<void>(resolveExit => {
        worker!.once('exit', () => resolveExit());
        worker!.kill();
      });
    }
    if (service) await service.stop();
  };
  const abort = () => {
    void cleanup().finally(() => process.exit(130));
  };
  process.once('SIGINT', abort);
  process.once('SIGTERM', abort);
  try {
    service = await startService({
      beforeStart: async (_directory, root) => {
        await rm(join(root, 'crate.obj'), { force: true });
        await mkdir(join(root, 'materials'), { recursive: true });
        await mkdir(join(root, 'textures'), { recursive: true });
        await copyFile(join(DEPENDENCY_FIXTURES, 'crate.obj'), join(root, 'textured_crate.obj'));
        await copyFile(join(DEPENDENCY_FIXTURES, 'materials', 'crate.mtl'), join(root, 'materials', 'crate.mtl'));
        await copyFile(join(DEPENDENCY_FIXTURES, 'textures', 'base_color.png'), join(root, 'textures', 'base_color.png'));
        await writeFile(join(root, 'icon.png'), solidPng(48, 48, [59, 130, 246]));
        await writeFile(
          join(root, 'pyramid.obj'),
          Buffer.from('o Pyramid\nv -0.5 0 -0.5\nv 0.5 0 -0.5\nv 0.5 0 0.5\nv -0.5 0 0.5\nv 0 1 0\nf 1 2 3 4\nf 1 2 5\nf 2 3 5\nf 3 4 5\nf 4 1 5\n'),
        );
      },
    });
    worker = await startWorker(service);
    const args = [
      resolve(ADMIN_ROOT, 'node_modules/tsx/dist/cli.mjs'),
      resolve(ADMIN_ROOT, 'tools/auto-tag.ts'),
      '--provider', 'lmstudio',
      '--server', service.origin,
      '--token-file', join(service.directory, 'agent.txt'),
      '--state-file', join(service.directory, 'auto-tag-live-state.json'),
      '--limit', '6',
    ];
    if (values.model) args.push('--model', values.model);
    if (values['model-server']) args.push('--model-server', values['model-server']);
    console.log('Disposable library ready (' + service.origin + '); running LM Studio auto-tag on 6 varied assets.');
    const code = await new Promise<number>((resolveCode, reject) => {
      child = spawn(process.execPath, args, { cwd: ADMIN_ROOT, windowsHide: true, stdio: ['ignore', 'inherit', 'inherit'] });
      child.once('error', reject);
      child.once('exit', exitCode => resolveCode(exitCode ?? 1));
    });
    process.exitCode = code;
  } finally {
    process.removeListener('SIGINT', abort);
    process.removeListener('SIGTERM', abort);
    await cleanup();
  }
}

main().catch(error => {
  console.error(error instanceof Error ? error.message : 'LM Studio live test failed.');
  process.exitCode = 1;
});
