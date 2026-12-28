import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The CI browser job runs Playwright shard 1/2 and 2/2. Compare both listed shards with the
// full `playwright test --list` output so a config change cannot silently drop or duplicate tests.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const admin = resolve(root, 'Admin');
const playwrightCli = resolve(admin, 'node_modules/@playwright/test/cli.js');
const shardCount = 2;

if (!existsSync(playwrightCli)) {
    console.error(`Playwright CLI not found at ${playwrightCli}; install Admin dependencies first.`);
    process.exit(1);
}

function listTests(extraArgs) {
    const result = spawnSync(
        process.execPath,
        [playwrightCli, 'test', '--list', '--reporter=json', ...extraArgs],
        { cwd: admin, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 },
    );
    if (result.status !== 0) {
        console.error(`playwright test --list ${extraArgs.join(' ')} failed (exit ${result.status})`);
        if (result.stderr) console.error(result.stderr);
        process.exit(1);
    }
    const report = JSON.parse(result.stdout);
    if (Array.isArray(report.errors) && report.errors.length > 0) {
        console.error(`Playwright list reported errors: ${JSON.stringify(report.errors)}`);
        process.exit(1);
    }
    const tests = [];
    const walk = (suites) => {
        for (const suite of suites ?? []) {
            for (const spec of suite.specs ?? []) {
                tests.push({
                    file: spec.file,
                    title: spec.title,
                    id: spec.id ?? `${spec.file}:${spec.line}:${spec.title}`,
                });
            }
            walk(suite.suites);
        }
    };
    walk(report.suites);
    return new Map(tests.map((test) => [test.id, test]));
}

const describe = (test) => `${test.file} :: ${test.title}`;
const fail = (message) => {
    console.error(message);
    process.exit(1);
};

const full = listTests([]);
const shards = [];
for (let shard = 1; shard <= shardCount; shard += 1) {
    shards.push(listTests([`--shard=${shard}/${shardCount}`]));
}

const seen = new Map();
for (let index = 0; index < shards.length; index += 1) {
    for (const [id, test] of shards[index]) {
        if (seen.has(id)) {
            fail(`Test appears in more than one shard: ${describe(test)}`);
        }
        seen.set(id, index + 1);
    }
}

const missing = [...full.values()].filter((test) => !seen.has(test.id));
const extra = [...seen.keys()].filter((id) => !full.has(id)).map((id) => shards.flatMap((shard) => [...shard.values()]).find((test) => test.id === id));
if (missing.length > 0 || extra.length > 0) {
    if (missing.length > 0) console.error(`Missing from shards:\n${missing.map(describe).join('\n')}`);
    if (extra.length > 0) console.error(`Not in full list:\n${extra.map(describe).join('\n')}`);
    fail(`Shard partition mismatch: full=${full.size}, shards=${shards.map((shard) => shard.size).join('+')}=${seen.size}, missing=${missing.length}, extra=${extra.length}`);
}

console.log(`Playwright shard partition matches full list: ${full.size} tests = ${shards.map((shard) => shard.size).join(' + ')}.`);
