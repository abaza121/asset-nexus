import {test,expect,type APIRequestContext,type Page} from '@playwright/test';
import type {ChildProcess} from 'node:child_process';
import {readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {startService,type Service} from './fixture';
import {startWorker,draft,post} from './agent-fixture';

let service:Service,worker:ChildProcess;
test.beforeEach(async()=>{service=await startService();worker=await startWorker(service);});
test.afterEach(async()=>{worker?.kill();await service?.stop();});

async function connect(page:Page){
 await page.goto(service.origin+'/admin/');
 await page.getByLabel('Admin token',{exact:true}).fill(service.tokens.admin);
 await page.getByRole('button',{name:'Connect',exact:true}).click();
}
async function annotation(request:APIRequestContext,name:string){
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const asset=assets.items.find(item=>item.name===name);
 expect(asset,name).toBeDefined();
 return await (await request.get(service.origin+'/api/v1/assets/'+asset!.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {version:number;tags:string[];description:string;assetRevision:string};
}
function reviewBodies(page:Page){
 const bodies:Record<string,unknown>[]=[];
 page.on('request',request=>{
  if(request.method()==='POST'&&/\/api\/v1\/suggestions\/[^/]+\/review$/.test(new URL(request.url()).pathname))bodies.push(request.postDataJSON() as Record<string,unknown>);
 });
 return bodies;
}

test('human accepts edited metadata from model claims backed by real screenshots',async({page,request})=>{
 await draft(service,['review-me']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 await expect(page.getByLabel('Suggestion status')).toHaveValue('pending');
 await expect(page.getByText('deterministic supplied tags; no AI inference',{exact:true})).toBeVisible();
 await expect(page.getByText('Self-reported confidence (unverified)',{exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Suggested metadata',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Current reviewed tags',exact:true})).toBeVisible();
 await expect(page.getByRole('img',{name:'Capture isometric',exact:true})).toBeVisible();
 await expect(page.getByText('Render warnings: materialsIncomplete',{exact:true})).toBeVisible();
 await page.getByLabel('Final reviewed tags').fill('human-edited-result');
 await page.getByLabel('Final reviewed description').fill('Human approved description');
 const bodies=reviewBodies(page);
 await page.getByRole('button',{name:'Accept suggestion',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Suggestion accepted');
 await expect(page.getByLabel('Suggestion status')).toBeFocused();
 expect(bodies).toHaveLength(1);
 expect(bodies[0].decision).toBe('accept');
 expect(bodies[0].assetRevision).toMatch(/^[a-f0-9]{64}$/);
 expect(bodies[0].expectedAnnotationVersion).toBe(0);
 expect(bodies[0].tags).toEqual(['human-edited-result']);
 expect(bodies[0].description).toBe('Human approved description');
 await expect(page.getByText('No suggestions in this page.',{exact:true})).toBeVisible();
 await page.getByLabel('Suggestion status').selectOption('accepted');
 await expect(page.getByText('human-edited-result',{exact:true})).toBeVisible();
 await expect(page.getByText('Review outcome: accepted',{exact:true})).toBeVisible();
 const crate=await annotation(request,'crate.obj');
 expect(crate.version).toBe(1);
 expect(crate.tags).toEqual(['human-edited-result']);
 expect(crate.description).toBe('Human approved description');
 const picture=await annotation(request,'picture.png');
 expect(picture.version).toBe(0);
 expect(picture.tags).toEqual([]);
});

test('reject records outcome and only shifts the suggestion filter, leaving reviewed tags unchanged',async({page,request})=>{
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const crate=assets.items.find(item=>item.name==='crate.obj')!;
 const seeded=await request.patch(service.origin+'/api/v1/assets/'+crate.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin,'Idempotency-Key':crypto.randomUUID()},data:{assetRevision:crate.revision,expectedVersion:0,tags:['baseline'],description:'Human baseline'}});
 expect(seeded.status()).toBe(200);
 const pictureBefore=await annotation(request,'picture.png');
 await draft(service,['reject-me']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 const bodies=reviewBodies(page);
 await page.getByRole('button',{name:'Reject suggestion',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Suggestion rejected');
 await expect(page.getByLabel('Suggestion status')).toBeFocused();
 expect(bodies).toHaveLength(1);
 expect(bodies[0].decision).toBe('reject');
 expect(bodies[0].assetRevision).toMatch(/^[a-f0-9]{64}$/);
 expect(bodies[0].expectedAnnotationVersion).toBe(1);
 expect(bodies[0]).not.toHaveProperty('tags');
 expect(bodies[0]).not.toHaveProperty('description');
 await expect(page.getByText('No suggestions in this page.',{exact:true})).toBeVisible();
 await page.getByLabel('Suggestion status').selectOption('rejected');
 await expect(page.getByText('1 suggestions',{exact:true})).toBeVisible();
 await expect(page.getByText('Review outcome: rejected',{exact:true})).toBeVisible();
 await expect(page.getByText('baseline',{exact:true})).toBeVisible();
 await page.getByLabel('Suggestion status').selectOption('accepted');
 await expect(page.getByText('0 suggestions',{exact:true})).toBeVisible();
 await expect(page.getByText('No suggestions in this page.',{exact:true})).toBeVisible();
 const crateAfter=await annotation(request,'crate.obj');
 expect(crateAfter.version).toBe(1);
 expect(crateAfter.tags).toEqual(['baseline']);
 expect(crateAfter.description).toBe('Human baseline');
 const pictureAfter=await annotation(request,'picture.png');
 expect(pictureAfter.version).toBe(pictureBefore.version);
 expect(pictureAfter.tags).toEqual(pictureBefore.tags);
});

test('newer human edits block approval until the review shows current metadata',async({page,request})=>{
 await draft(service,['conflict-me']);
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const crate=assets.items.find(item=>item.name==='crate.obj')!;
 const edited=await request.patch(service.origin+'/api/v1/assets/'+crate.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin,'Idempotency-Key':crypto.randomUUID()},data:{assetRevision:crate.revision,expectedVersion:0,tags:['newer-human'],description:'newer edit'}});
 expect(edited.status()).toBe(200);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 await expect(page.getByText('pending · newer human edit',{exact:true})).toBeVisible();
 await expect(page.getByText('newer-human',{exact:true})).toBeVisible();
 await expect(page.getByText('newer edit',{exact:true})).toBeVisible();
 const blocked='Current content or human annotations changed. Acceptance is blocked; refresh and request a new current draft.';
 await expect(page.getByText(blocked,{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toBeEnabled();
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'Refresh review',exact:true}).click();
 await expect(page.getByText(blocked,{exact:true})).toBeVisible();
 await expect(page.getByText('newer-human',{exact:true})).toBeVisible();
 await expect(page.getByText('newer edit',{exact:true})).toBeVisible();
 const current=await annotation(request,'crate.obj');
 expect(current.version).toBe(1);
 expect(current.tags).toEqual(['newer-human']);
 expect(current.description).toBe('newer edit');
});

test('stale asset evidence blocks approval with a refresh recovery action',async({page,request})=>{
 await draft(service,['stale-me']);
 await writeFile(join(service.root,'crate.obj'),(await readFile(join(service.root,'crate.obj'),'utf8'))+'\n# changed after draft\n');
 const scan=await post(service,'/api/v1/rescans','admin',{});
 await expect.poll(async()=>{
  const status=await (await request.get(service.origin+(scan as {statusUrl:string}).statusUrl,{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {status:string};
  return status.status;
 }).toBe('succeeded');
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 await expect(page.getByText('pending · stale',{exact:true})).toBeVisible();
 const blocked='Current content or human annotations changed. Acceptance is blocked; refresh and request a new current draft.';
 await expect(page.getByText(blocked,{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeDisabled();
 await expect(page.getByText('Saved evidence unavailable.',{exact:true})).toHaveCount(4);
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'Refresh review',exact:true}).click();
 await expect(page.getByText(blocked,{exact:true})).toBeVisible();
 await expect(page.getByText('pending · stale',{exact:true})).toBeVisible();
});

test('unsaved review edits prompt before switching suggestions or leaving',async({page})=>{
 await draft(service,['first-draft']);
 await draft(service,['second-draft']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 await expect(page.getByText('2 suggestions',{exact:true})).toBeVisible();
 const rows=page.locator('.asset-row');
 await expect(rows).toHaveCount(2);
 const pressed=await rows.evaluateAll(elements=>elements.map(element=>element.getAttribute('aria-pressed')));
 const activeIndex=pressed.indexOf('true');
 expect(activeIndex).toBeGreaterThanOrEqual(0);
 const otherRow=rows.nth(activeIndex===0?1:0);
 await page.getByLabel('Final reviewed tags').fill('unsaved-final');
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('Discard unsaved review edits');await dialog.dismiss();});
 await otherRow.click();
 await expect(rows.nth(activeIndex)).toHaveAttribute('aria-pressed','true');
 await expect(page.getByLabel('Final reviewed tags')).toHaveValue('unsaved-final');
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('Discard unsaved review edits');await dialog.dismiss();});
 await page.getByRole('button',{name:'Library',exact:true}).click();
 await expect(page.getByRole('heading',{name:'AI suggestions',exact:true})).toBeVisible();
 await expect(page.getByLabel('Final reviewed tags')).toHaveValue('unsaved-final');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'Library',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Asset library',exact:true})).toBeVisible();
});

async function holdNextAnnotationRefetch(page:Page){
 let reached!:()=>void;const started=new Promise<void>(resolve=>{reached=resolve});
 let release!:()=>void;const gate=new Promise<void>(resolve=>{release=resolve});
 let hit=false;
 await page.route('**/api/v1/assets/*/annotations',async route=>{
  if(route.request().method()!=='GET'||hit)return route.continue();
  hit=true;reached();await gate;return route.continue();
 });
 return {started,release};
}
async function reconnect(page:Page){
 await page.evaluate(()=>{window.dispatchEvent(new Event('offline'));window.dispatchEvent(new Event('online'));});
}

test('unsaved review edits survive a background refetch with the same data',async({page})=>{
 await draft(service,['refetch-same']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 const tags=page.getByLabel('Final reviewed tags');
 const description=page.getByLabel('Final reviewed description');
 await expect(tags).toBeVisible();
 await tags.fill('unsaved-tag-keep');
 await description.fill('Unsaved description keep');
 const refetch=await holdNextAnnotationRefetch(page);
 await reconnect(page);
 await refetch.started;
 await expect(tags).toHaveValue('unsaved-tag-keep');
 await expect(description).toHaveValue('Unsaved description keep');
 await expect(tags).toBeEnabled();
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toBeDisabled();
 refetch.release();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toBeEnabled();
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeEnabled();
 await expect(tags).toHaveValue('unsaved-tag-keep');
 await expect(description).toHaveValue('Unsaved description keep');
});

test('unsaved review edits survive a refetch with a newer annotation version and Accept stays blocked with a reason',async({page,request})=>{
 await draft(service,['refetch-newer']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 const tags=page.getByLabel('Final reviewed tags');
 const description=page.getByLabel('Final reviewed description');
 await expect(tags).toBeVisible();
 await tags.fill('unsaved-edit-before-refetch');
 await description.fill('Unsaved description before newer version');
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const crate=assets.items.find(item=>item.name==='crate.obj')!;
 const current=await annotation(request,'crate.obj');
 const edited=await request.patch(service.origin+'/api/v1/assets/'+crate.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},data:{assetRevision:current.assetRevision,expectedVersion:current.version,tags:['newer-human-tag'],description:'Newer human description'}});
 expect(edited.status()).toBe(200);
 const refetch=await holdNextAnnotationRefetch(page);
 await reconnect(page);
 await refetch.started;
 await expect(tags).toHaveValue('unsaved-edit-before-refetch');
 await expect(description).toHaveValue('Unsaved description before newer version');
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toBeDisabled();
 refetch.release();
 await expect(page.getByText('newer-human-tag',{exact:true})).toBeVisible();
 await expect(page.getByText('Newer human description',{exact:true})).toBeVisible();
 await expect(tags).toHaveValue('unsaved-edit-before-refetch');
 await expect(description).toHaveValue('Unsaved description before newer version');
 await expect(page.getByText('Current content or human annotations changed. Acceptance is blocked; refresh and request a new current draft.',{exact:true})).toBeVisible();
 await expect(page.getByText(/A newer annotation version is current; your edits are kept/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toBeEnabled();
});

test('fast Reject after another review waits for fresh annotation data and never sends an old version',async({page,request})=>{
 await draft(service,['first-review']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const crate=assets.items.find(item=>item.name==='crate.obj')!;
 const staleSnapshot=await (await request.get(service.origin+'/api/v1/assets/'+crate.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json();
 let mode:'stale'|'delay'='stale';
 let delayStarted!:()=>void;const delayReached=new Promise<void>(resolve=>{delayStarted=resolve});
 let releaseDelay!:()=>void;const delayGate=new Promise<void>(resolve=>{releaseDelay=resolve});
 await page.route('**/api/v1/assets/*/annotations',async route=>{
  if(route.request().method()!=='GET')return route.continue();
  if(mode==='stale')return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(staleSnapshot)});
  delayStarted();await delayGate;return route.continue();
 });
 await page.getByRole('button',{name:'Accept suggestion',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Suggestion accepted');
 await draft(service,['second-review']);
 mode='delay';
 await page.getByRole('button',{name:'Library',exact:true}).click();
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 await delayReached;
 await expect(page.getByText('Loading current catalog annotation…',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toHaveCount(0);
 const bodies=reviewBodies(page);
 releaseDelay();
 await expect(page.getByRole('button',{name:'Reject suggestion',exact:true})).toBeEnabled();
 await page.getByRole('button',{name:'Reject suggestion',exact:true}).click();
 await expect(page.getByRole('status')).toContainText('Suggestion rejected');
 expect(bodies).toHaveLength(1);
 expect(bodies[0].decision).toBe('reject');
 expect(bodies[0].expectedAnnotationVersion).toBe(1);
});

test('Refresh review asks only for unsaved edits and rebuilds the form from fresh suggestion, asset and annotation data',async({page,request})=>{
 await draft(service,['refresh-target']);
 await connect(page);
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 const tags=page.getByLabel('Final reviewed tags');
 const description=page.getByLabel('Final reviewed description');
 await expect(tags).toBeVisible();
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const crate=assets.items.find(item=>item.name==='crate.obj')!;
 const dialogs:string[]=[];
 let acceptDialog=false;
 page.on('dialog',async dialog=>{dialogs.push(dialog.message());if(acceptDialog)await dialog.accept();else await dialog.dismiss();});
 await tags.fill('discard-me');
 await description.fill('Discard this description');
 await page.getByRole('button',{name:'Refresh review',exact:true}).click();
 await expect.poll(()=>dialogs.length).toBe(1);
 expect(dialogs[0]).toContain('Unsaved final edits will be discarded');
 await expect(tags).toHaveValue('discard-me');
 await expect(description).toHaveValue('Discard this description');
 const current=await annotation(request,'crate.obj');
 const patched=await request.patch(service.origin+'/api/v1/assets/'+crate.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},data:{assetRevision:current.assetRevision,expectedVersion:current.version,tags:['fresh-human'],description:'Fresh human description'}});
 expect(patched.status()).toBe(200);
 const requests:string[]=[];
 page.on('request',request=>{
  if(request.method()!=='GET')return;
  const path=new URL(request.url()).pathname;
  if(path.startsWith('/api/v1/suggestions')||path==='/api/v1/assets/'+crate.id||path==='/api/v1/assets/'+crate.id+'/annotations')requests.push(path);
 });
 acceptDialog=true;
 await page.getByRole('button',{name:'Refresh review',exact:true}).click();
 await expect.poll(()=>dialogs.length).toBe(2);
 await expect(tags).toHaveValue('fresh-human, refresh-target');
 await expect(description).toHaveValue('Fresh human description\n\nSupplied fixture description; not visual inference.');
 expect(requests.some(path=>path.startsWith('/api/v1/suggestions'))).toBe(true);
 expect(requests.some(path=>path==='/api/v1/assets/'+crate.id)).toBe(true);
 expect(requests.some(path=>path==='/api/v1/assets/'+crate.id+'/annotations')).toBe(true);
 await expect(page.getByText(/A newer annotation version is current/)).toBeVisible();
 await expect(page.getByRole('button',{name:'Accept suggestion',exact:true})).toBeDisabled();
 const dialogsBefore=dialogs.length;
 const requestCount=requests.length;
 await page.getByRole('button',{name:'Refresh review',exact:true}).click();
 await expect.poll(()=>requests.length).toBeGreaterThan(requestCount);
 expect(dialogs.length).toBe(dialogsBefore);
 await expect(tags).toHaveValue('fresh-human, refresh-target');
});

test('untouched review form follows a newer annotation version without becoming dirty or prompting when leaving',async({page,request})=>{
 await draft(service,['untouched-fresh']);
 await connect(page);
 let dialogs=0;
 page.on('dialog',async dialog=>{dialogs++;await dialog.dismiss();});
 await page.getByRole('button',{name:'Review suggestions',exact:true}).click();
 const tags=page.getByLabel('Final reviewed tags');
 const description=page.getByLabel('Final reviewed description');
 await expect(tags).toHaveValue('untouched-fresh');
 await expect(description).toHaveValue('Supplied fixture description; not visual inference.');
 const assets=await (await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {items:{id:string;name:string;revision:string}[]};
 const crate=assets.items.find(item=>item.name==='crate.obj')!;
 const current=await annotation(request,'crate.obj');
 const patched=await request.patch(service.origin+'/api/v1/assets/'+crate.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin,'Content-Type':'application/json','Idempotency-Key':crypto.randomUUID()},data:{assetRevision:current.assetRevision,expectedVersion:current.version,tags:['newer-untouched-tag'],description:'Newer untouched description'}});
 expect(patched.status()).toBe(200);
 const refetch=await holdNextAnnotationRefetch(page);
 await reconnect(page);
 await refetch.started;
 refetch.release();
 await expect(page.getByText('newer-untouched-tag',{exact:true})).toBeVisible();
 await expect(tags).toHaveValue('newer-untouched-tag, untouched-fresh');
 await expect(description).toHaveValue('Newer untouched description\n\nSupplied fixture description; not visual inference.');
 await expect(page.getByText(/A newer annotation version is current/)).toBeVisible();
 await page.getByRole('button',{name:'Library',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Asset library',exact:true})).toBeVisible();
 expect(dialogs).toBe(0);
});
