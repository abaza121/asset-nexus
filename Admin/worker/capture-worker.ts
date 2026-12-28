import { chromium,type Browser } from '@playwright/test';
import { createHash,randomBytes,randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { z } from 'zod';
function safeCompanionRelative(path:string){if(!path||path.includes('\\'))return false;return path.split('/').every(segment=>{if(!segment)return false;let decoded:string;try{decoded=decodeURIComponent(segment);}catch{return false;}if(!decoded||decoded==='.'||decoded==='..'||/[\\/:]/.test(decoded))return false;for(let index=0;index<decoded.length;index++){const code=decoded.charCodeAt(index);if(code<32||code===127)return false;}return true;});}
export function allowedRequest(url:string,origin:string,jobId:string,file:string){try{if(url.includes('?')||url.includes('#'))return false;const rawPath=url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i,'');if(rawPath.includes('\\'))return false;for(const segment of rawPath.split('/')){let decoded:string;try{decoded=decodeURIComponent(segment);}catch{return false;}if(decoded==='.'||decoded==='..')return false;}const parsed=new URL(url);if(parsed.origin!==origin||parsed.search||parsed.hash)return false;const pathname=parsed.pathname;if(pathname==='/capture/'+jobId||pathname==='/api/v1/worker/jobs/'+jobId||pathname==='/files/'+file||/^\/assets\/[a-zA-Z0-9_.-]+\.(js|css)$/.test(pathname))return true;const dot=file.lastIndexOf('.');const assetId=dot>0?file.slice(0,dot):file;const prefix='/files/'+assetId+'/companions';if(pathname===prefix)return true;if(pathname.startsWith(prefix+'/'))return safeCompanionRelative(pathname.slice(prefix.length+1));return false;}catch{return false;}}
const jobSchema=z.object({id:z.uuid(),assetId:z.uuid(),assetRevision:z.string(),preset:z.enum(['model-v1','image-v1'])});
export type CaptureJob=z.infer<typeof jobSchema>;
async function post(origin:string,token:string,path:string,body:unknown,key=randomUUID(),binary=false){
 for(let attempt=0;attempt<3;attempt++){try{const response=await fetch(origin+path,{method:'POST',headers:{Authorization:'Bearer '+token,'Idempotency-Key':key,'Content-Type':binary?'image/png':'application/json'},body:binary?new Uint8Array(body as Buffer):JSON.stringify(body),signal:AbortSignal.timeout(8000)});if([429,503].includes(response.status)&&attempt<2){await pause(1000*(attempt+1));continue;}if(!response.ok)throw new Error('Worker operation failed ('+response.status+').');return await response.json() as unknown;}catch(error){if(attempt===2)throw error;await pause(500*(attempt+1));}}
 throw new Error('Worker request did not resolve.');
}
export async function renderJob(browser:Browser,origin:string,scope:string,job:CaptureJob,extension:string){
 const context=await browser.newContext({viewport:{width:1024,height:1200},deviceScaleFactor:1,serviceWorkers:'block'});
 try{
  await context.route('**/*',async route=>{if(!allowedRequest(route.request().url(),origin,job.id,job.assetId+'.'+extension))return route.abort('blockedbyclient');await route.continue({headers:{...route.request().headers(),Authorization:'Bearer '+scope}});});
  const page=await context.newPage();page.setDefaultTimeout(15000);await page.goto(origin+'/capture/'+job.id,{waitUntil:'domcontentloaded'});const viewer=page.getByTestId('asset-viewer');await page.waitForFunction(()=>{const node=document.querySelector('[data-testid="asset-viewer"]');const state=node?.getAttribute('data-state');return state==='ready'||state==='error'||state==='placeholder';});
  if(await viewer.getAttribute('data-state')!=='ready')throw new Error('Asset rendering failed.');
  const names=job.preset==='model-v1'?['front','right','back','isometric']:['image'];const views=[];
  for(const name of names){await page.getByRole('button',{name:name[0].toUpperCase()+name.slice(1),exact:true}).click();await page.waitForFunction(()=>document.querySelector('[data-testid="asset-viewer"]')?.getAttribute('data-state')==='ready');const bytes=await viewer.screenshot({type:'png',animations:'disabled'});if(bytes.length>2*1024*1024)throw new Error('Screenshot exceeds evidence budget.');views.push({name,bytes,sha256:createHash('sha256').update(bytes).digest('hex'),camera:{position:JSON.parse(await viewer.getAttribute('data-camera')??'[]') as number[],target:[0,0,0],fov:35}});}
  return {assetId:job.assetId,assetRevision:job.assetRevision,preset:job.preset,views,rendererVersion:await viewer.getAttribute('data-renderer'),browserVersion:browser.version(),warnings:JSON.parse(await viewer.getAttribute('data-warnings')??'[]') as string[],capturedAt:new Date().toISOString()};
 }finally{await context.close();}
}
export async function runWorker(origin:string,token:string,signal:AbortSignal){
 if(!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw new Error('Worker requires an exact IPv4 loopback origin.');
 const browser=await chromium.launch({args:['--use-angle=swiftshader','--enable-webgl','--enable-unsafe-swiftshader']});
 let announced=false;
 try{while(!signal.aborted){
  const scope=randomBytes(32).toString('hex');const scopeDigest=createHash('sha256').update(scope).digest('hex');let claim:unknown;
  try{claim=await post(origin,token,'/api/v1/worker/claims',{scopeDigest});}catch{if(!signal.aborted)await pause(1000);continue;}
  if(!announced){console.info("Capture worker ready.");announced=true;}
  const result=z.object({job:jobSchema.nullable()}).parse(claim);if(!result.job){await pause(1000);continue;}const job=result.job;
  const heartbeat=setInterval(()=>{void post(origin,token,'/api/v1/worker/jobs/'+job.id+'/heartbeat',{}).catch(()=>{});},10000);
  try{
   const response=await fetch(origin+'/api/v1/worker/jobs/'+job.id,{headers:{Authorization:'Bearer '+token},signal:AbortSignal.timeout(8000)});if(!response.ok)throw new Error('Assignment unavailable.');const info=z.object({asset:z.object({extension:z.string()})}).parse(await response.json());
   const evidence=await Promise.race([renderJob(browser,origin,scope,job,info.asset.extension),pause(45000).then(()=>{throw new Error('Render deadline exceeded.');})]);
   for(const view of evidence.views)await post(origin,token,'/api/v1/worker/jobs/'+job.id+'/artifacts/'+view.name,view.bytes,randomUUID(),true);
   const manifest={...evidence,views:evidence.views.map(({name,sha256,camera})=>({name,sha256,camera}))};await post(origin,token,'/api/v1/worker/jobs/'+job.id+'/complete',{status:'succeeded',manifest});
  }catch{try{await post(origin,token,'/api/v1/worker/jobs/'+job.id+'/complete',{status:'failed',errorCode:'RENDER_FAILED'});}catch{/* Lease expiry is the durable fallback when transport is lost. */}}
  finally{clearInterval(heartbeat);}
 }}finally{await browser.close();}
}


