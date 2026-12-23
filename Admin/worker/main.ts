import { parseArgs } from 'node:util';import { readFile } from 'node:fs/promises';import { runWorker } from './capture-worker';
const {values}=parseArgs({options:{server:{type:'string'},'token-file':{type:'string'}}});if(!values.server||!values['token-file'])throw new Error('Use --server http://127.0.0.1:PORT --token-file PATH');
const abort=new AbortController();process.on('SIGINT',()=>abort.abort());process.on('SIGTERM',()=>abort.abort());
await runWorker(values.server,(await readFile(values['token-file'],'utf8')).trim(),abort.signal);
