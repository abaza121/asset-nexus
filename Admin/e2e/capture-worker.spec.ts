import {copyFile, mkdir, readFile, writeFile} from 'node:fs/promises';import { test,expect } from '@playwright/test';import {spawn,type ChildProcess} from 'node:child_process';import {join,resolve} from 'node:path';import {createHash} from 'node:crypto';import {PNG} from 'pngjs';import {startService,type Service} from './fixture';
let service:Service,worker:ChildProcess;
test.beforeAll(async()=>{service=await startService();worker=spawn(process.execPath,[resolve('node_modules/tsx/dist/cli.mjs'),'worker/main.ts','--server',service.origin,'--token-file',join(service.directory,'capture-worker.txt')],{windowsHide:true,stdio:['ignore','pipe','pipe']});await new Promise<void>((ok,fail)=>{const timer=setTimeout(()=>fail(new Error('Worker did not become ready')),15000);worker.stdout?.on('data',chunk=>{if(String(chunk).includes('Capture worker ready.')){clearTimeout(timer);ok();}});worker.once('exit',()=>{clearTimeout(timer);fail(new Error('Worker exited'));});});});
test.afterAll(async()=>{worker?.kill();await service?.stop();});
for(const extension of ['obj','png'])test('real worker publishes revision-bound '+extension+' screenshots',async({request},info)=>{
 const headers={Authorization:'Bearer '+service.tokens.agent};const assets=await (await request.get(service.origin+'/api/v1/assets',{headers})).json();const asset=assets.items.find((a:{extension:string})=>a.extension===extension);const response=await request.post(service.origin+'/api/v1/assets/'+asset.id+'/captures',{headers:{...headers,'Idempotency-Key':crypto.randomUUID()},data:{assetRevision:asset.revision,preset:extension==='obj'?'model-v1':'image-v1'}});expect(response.status()).toBe(202);let job=await response.json();
 await expect.poll(async()=>{job=await (await request.get(service.origin+job.statusUrl,{headers})).json();return job.status;},{timeout:45000}).toBe('succeeded');expect(job.manifest.assetRevision).toBe(asset.revision);expect(job.manifest.views).toHaveLength(extension==='obj'?4:1);await writeFile(info.outputPath('manifest.json'),JSON.stringify(job.manifest,null,2));
 if(extension==='png'){await service.restart();const persisted=await (await request.get(service.origin+job.statusUrl,{headers})).json();expect(persisted.manifest).toEqual(job.manifest);expect(persisted.status).toBe('succeeded');}
 for(const view of job.manifest.views){const image=await request.get(service.origin+'/api/v1/captures/'+job.id+'/images/'+view.name+'.png',{headers});expect(image.status()).toBe(200);const bytes=await image.body();expect(createHash('sha256').update(bytes).digest('hex')).toBe(view.sha256);const png=PNG.sync.read(bytes);expect([png.width,png.height]).toEqual([1024,1024]);const colors=new Set<string>();for(let i=0;i<png.data.length;i+=4)colors.add(png.data.subarray(i,i+3).toString('hex'));expect(colors.size).toBeGreaterThan(2);await writeFile(info.outputPath(view.name+'.png'),bytes);await info.attach(view.name,{body:bytes,contentType:'image/png'});}
});

test('renderer failure leaves the service usable and cannot fabricate evidence',async({request})=>{
 await writeFile(join(service.root,'invalid.obj'),'not renderable');
 const admin={Authorization:'Bearer '+service.tokens.admin,'Idempotency-Key':crypto.randomUUID()};const scan=await (await request.post(service.origin+'/api/v1/rescans',{headers:admin,data:{}})).json();await expect.poll(async()=>{const result=await (await request.get(service.origin+scan.statusUrl,{headers:admin})).json();return result.status;}).toBe('succeeded');
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:admin})).json();const asset=assets.items.find((a:{name:string})=>a.name==='invalid.obj');const headers={Authorization:'Bearer '+service.tokens.agent,'Idempotency-Key':crypto.randomUUID()};let response=await request.post(service.origin+'/api/v1/assets/'+asset.id+'/captures',{headers,data:{assetRevision:asset.revision,preset:'model-v1'}});await expect.poll(async()=>{if(response.status()===503){const denial=await response.json();expect(denial.error.code).toBe('WORKER_UNAVAILABLE');response=await request.post(service.origin+'/api/v1/assets/'+asset.id+'/captures',{headers:{...headers,'Idempotency-Key':crypto.randomUUID()},data:{assetRevision:asset.revision,preset:'model-v1'}});}return response.status();},{intervals:[1000],timeout:5000}).toBe(202);let job=await response.json();await expect.poll(async()=>{job=await (await request.get(service.origin+job.statusUrl,{headers})).json();return job.status;},{timeout:45000}).toBe('failed');expect(job.errorCode).toBe('RENDER_FAILED');expect(job.manifest).toBeNull();expect((await request.get(service.origin+'/api/v1/assets',{headers})).status()).toBe(200);expect((await request.get(service.origin+'/api/v1/captures/'+job.id+'/images/front.png',{headers})).status()).toBe(404);
});

async function uploadTexturedCrate() {
 const dependencyRoot=resolve('../Package/Samples~/HostedCatalog/Dependencies');
 const crate=await readFile(resolve(dependencyRoot,'crate.obj'));
 const mtl=await readFile(resolve(dependencyRoot,'materials/crate.mtl'));
 const texture=await readFile(resolve(dependencyRoot,'textures/base_color.png'));
 const form=new FormData();
 form.append('file',new Blob([crate.slice()]),'crate.obj');
 form.append('companion',new Blob([mtl.slice()]),'materials/crate.mtl');
 form.append('companion',new Blob([texture.slice()],{type:'image/png'}),'textures/base_color.png');
 const response=await fetch(service.origin+'/api/v1/assets',{method:'POST',headers:{Authorization:'Bearer '+service.tokens.admin,'Idempotency-Key':crypto.randomUUID()},body:form});
 const body=await response.text();
 expect(response.status,body).toBe(201);
 return JSON.parse(body) as {id:string;revision:string};
}

function orangePixels(png: import('pngjs').PNG) {
 let count=0;
 for(let i=0;i<png.data.length;i+=4){
  const r=png.data[i],g=png.data[i+1],b=png.data[i+2];
  if(r>80&&r>g*1.25&&g>b*1.5)count++;
 }
 return count;
}

async function captureCrate(request: import('@playwright/test').APIRequestContext, asset: {id:string;revision:string}, label: string, info: import('@playwright/test').TestInfo) {
 const agent={Authorization:'Bearer '+service.tokens.admin};
 const response=await request.post(service.origin+'/api/v1/assets/'+asset.id+'/captures',{headers:{...agent,'Idempotency-Key':crypto.randomUUID()},data:{assetRevision:asset.revision,preset:'model-v1'}});
 expect(response.status()).toBe(202);
 let job=await response.json();
 await expect.poll(async()=>{job=await (await request.get(service.origin+job.statusUrl,{headers:agent})).json();return job.status;},{timeout:45000}).toBe('succeeded');
 expect(job.manifest.rendererVersion).toBe('three-187-materials-v1');
 expect(job.manifest.warnings).toEqual([]);
 expect(job.manifest.views).toHaveLength(4);
 const isometric=await request.get(service.origin+'/api/v1/captures/'+job.id+'/images/isometric.png',{headers:agent});
 expect(isometric.status()).toBe(200);
 const bytes=await isometric.body();
 const png=PNG.sync.read(bytes);
 expect([png.width,png.height]).toEqual([1024,1024]);
 expect(orangePixels(png)).toBeGreaterThan(1000);
 await writeFile(info.outputPath(label+'.png'),bytes);
 await info.attach(label,{body:bytes,contentType:'image/png'});
}

test('real capture of an uploaded textured crate renders its orange material and companion texture',async({request},info)=>{
 const asset=await uploadTexturedCrate();
 await captureCrate(request,asset,'uploaded-textured-crate',info);
});

test('real capture of a scanned textured crate reads indexed companions',async({request},info)=>{
 const dependencyRoot=resolve('../Package/Samples~/HostedCatalog/Dependencies');
 await mkdir(join(service.root,'scanned','materials'),{recursive:true});
 await mkdir(join(service.root,'scanned','textures'),{recursive:true});
 await copyFile(resolve(dependencyRoot,'crate.obj'),join(service.root,'scanned','crate.obj'));
 await copyFile(resolve(dependencyRoot,'materials/crate.mtl'),join(service.root,'scanned','materials','crate.mtl'));
 await copyFile(resolve(dependencyRoot,'textures/base_color.png'),join(service.root,'scanned','textures','base_color.png'));
 const admin={Authorization:'Bearer '+service.tokens.admin,'Idempotency-Key':crypto.randomUUID()};
 const scan=await request.post(service.origin+'/api/v1/rescans',{headers:admin,data:{}});
 expect(scan.status()).toBe(202);
 const scanJob=await scan.json();
 await expect.poll(async()=>await (await request.get(service.origin+scanJob.statusUrl,{headers:{Authorization:'Bearer '+service.tokens.admin}})).json().then(body=>body.status),{timeout:20000}).toBe('succeeded');
 const assets=await (await request.get(service.origin+'/api/v1/assets?pageSize=100',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json();
 const asset=assets.items.find((item:{relativePath:string})=>item.relativePath==='scanned/crate.obj');
 expect(asset).toBeDefined();
 expect(asset.origin).toBe('scan');
 await captureCrate(request,asset,'scanned-textured-crate',info);
});

