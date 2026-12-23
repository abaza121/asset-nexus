import {test,expect,type Page} from '@playwright/test';
import type {ChildProcess} from 'node:child_process';
import {copyFile,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {startService,type Service} from './fixture';
import {startWorker} from './agent-fixture';

let service:Service,worker:ChildProcess|undefined;
test.beforeEach(async()=>{service=await startService();});
test.afterEach(async()=>{await stopWorker();await service?.stop();});

async function stopWorker(){
 const active=worker;worker=undefined;
 if(!active||active.exitCode!==null)return;
 await new Promise<void>(resolve=>{active.once('exit',()=>resolve());active.kill();});
}
async function connect(page:Page){
 await page.goto(service.origin+'/admin/');
 await page.getByLabel('Admin token',{exact:true}).fill(service.tokens.admin);
 await page.getByRole('button',{name:'Connect',exact:true}).click();
}
function captureStatusRequests(page:Page){
 let count=0;
 page.on('request',request=>{
  if(request.method()==='GET'&&/^\/api\/v1\/captures\/[^/]+$/.test(new URL(request.url()).pathname))count++;
 });
 return ()=>count;
}
test('absent-worker capture leaves manual editing usable and explicit rescan refreshes results',async({page})=>{
 await connect(page);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await page.getByRole('button',{name:'Capture asset',exact:true}).click();
 await expect(page.getByRole('alert')).toContainText('worker');
 await page.getByLabel('Reviewed tags').fill('manual-still-works');
 await page.getByRole('button',{name:'Save annotation',exact:true}).click();
 await expect(page.getByText('Annotation version 1',{exact:true})).toBeVisible();
 await copyFile(join(service.root,'picture.png'),join(service.root,'new.png'));
 await page.getByRole('button',{name:'Rescan folder',exact:true}).click();
 await expect(page.getByText('4 assets',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'new.png',exact:true})).toBeVisible();
});

test('queued capture can be canceled and polling stops on unmount and terminal state',async({page})=>{
 worker=await startWorker(service);
 await stopWorker();
 const statusRequests=captureStatusRequests(page);
 await connect(page);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await page.getByRole('button',{name:'Capture asset',exact:true}).click();
 await expect(page.getByText('Capture queued',{exact:true})).toBeVisible();
 await expect.poll(statusRequests).toBeGreaterThan(0);
 await page.getByRole('button',{name:'picture.png',exact:true}).click();
 await expect(page.getByRole('heading',{name:'picture.png',exact:true})).toBeVisible();
 const afterUnmount=statusRequests();
 await page.waitForTimeout(1500);
 expect(statusRequests()).toBe(afterUnmount);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await expect(page.getByText('Capture queued',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Cancel capture',exact:true}).click();
 await expect(page.getByText('Capture canceled',{exact:true})).toBeVisible();
 const afterCancel=statusRequests();
 await page.waitForTimeout(1500);
 expect(statusRequests()).toBe(afterCancel);
 await page.getByLabel('Reviewed tags').fill('manual-after-cancel');
 await page.getByRole('button',{name:'Save annotation',exact:true}).click();
 await expect(page.getByText('Annotation version 1',{exact:true})).toBeVisible();
});

test('real capture reaches succeeded with warnings and stale revisions drop old evidence',async({page})=>{
 worker=await startWorker(service);
 const statusRequests=captureStatusRequests(page);
 await connect(page);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await page.getByRole('button',{name:'Capture asset',exact:true}).click();
 await expect(page.getByText(/Capture (queued|running|succeeded)/)).toBeVisible();
 await expect(page.getByText('Capture succeeded',{exact:true})).toBeVisible({timeout:45000});
 await expect(page.getByText('Render warnings: materialsIncomplete',{exact:true})).toBeVisible();
 await expect(page.getByRole('img',{name:'Capture isometric',exact:true})).toBeVisible();
 const afterSuccess=statusRequests();
 await page.waitForTimeout(1500);
 expect(statusRequests()).toBe(afterSuccess);
 const oldRevision=await page.getByText(/Revision [a-f0-9]{64}/).textContent();
 await writeFile(join(service.root,'crate.obj'),(await readFile(join(service.root,'crate.obj'),'utf8'))+'\n# changed after capture\n');
 await page.getByRole('button',{name:'Rescan folder',exact:true}).click();
 await expect(page.getByText('Rescan succeeded: 3 assets',{exact:true})).toBeVisible();
 await expect(page.getByText(/Revision [a-f0-9]{64}/)).not.toHaveText(oldRevision!);
 await expect(page.getByText('Capture succeeded',{exact:true})).toHaveCount(0);
 await expect(page.getByRole('img',{name:'Capture isometric',exact:true})).toHaveCount(0);
 await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state','ready');
 await page.getByLabel('Reviewed tags').fill('post-rescan-edit');
 await page.getByRole('button',{name:'Save annotation',exact:true}).click();
 await expect(page.getByText('Annotation version 1',{exact:true})).toBeVisible();
});

test('unsupported formats keep manual annotation usable and failed rescans report counts',async({page})=>{
 await writeFile(join(service.root,'sound.mp3'),'not an audio asset');
 await connect(page);
 await page.getByRole('button',{name:'Rescan folder',exact:true}).click();
 await expect(page.getByText('Rescan succeeded: 4 assets',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'sound.mp3',exact:true}).click();
 await expect(page.getByText('This format has no supported visual capture; manual annotations remain available.',{exact:true})).toBeVisible();
 await expect(page.getByRole('button',{name:'Capture asset',exact:true})).toBeDisabled();
 await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state','error');
 await expect(page.getByText('Unsupported visual capture format.',{exact:true})).toBeVisible();
 await page.getByLabel('Reviewed tags').fill('audio-ok');
 await page.getByRole('button',{name:'Save annotation',exact:true}).click();
 await expect(page.getByText('Annotation version 1',{exact:true})).toBeVisible();
 const rescanId='11111111-1111-4111-8111-111111111111';
 let statusGets=0;
 await page.route('**/api/v1/rescans**',route=>{
  const request=route.request();const pathname=new URL(request.url()).pathname;
  if(request.method()==='POST'&&pathname==='/api/v1/rescans')return route.fulfill({status:202,contentType:'application/json',body:JSON.stringify({id:rescanId,status:'queued',statusUrl:'/api/v1/rescans/'+rescanId})});
  if(request.method()==='GET'&&pathname==='/api/v1/rescans/'+rescanId){statusGets++;return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({id:rescanId,status:'failed',count:0,errorCode:'SCAN_FAILED'})});}
  return route.continue();
 });
 await page.getByRole('button',{name:'Rescan folder',exact:true}).click();
 await expect(page.getByText('Rescan failed: 0 assets · SCAN_FAILED; previous generation retained.',{exact:true})).toBeVisible();
 const afterFailure=statusGets;
 await page.waitForTimeout(1500);
 expect(statusGets).toBe(afterFailure);
});
