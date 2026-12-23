import {test,expect,type APIRequestContext,type Page} from '@playwright/test';
import {spawnSync} from 'node:child_process';
import {readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {startService,type Service} from './fixture';

let service:Service;
test.beforeEach(async()=>{service=await startService();});
test.afterEach(async()=>{await service?.stop();});

async function connect(page:Page){
 await page.goto(service.origin+'/admin/');
 await page.getByLabel('Admin token',{exact:true}).fill(service.tokens.admin);
 await page.getByRole('button',{name:'Connect',exact:true}).click();
}
async function assetId(request:APIRequestContext,name:string){
 const response=await request.get(service.origin+'/api/v1/assets',{headers:{Authorization:'Bearer '+service.tokens.admin}});
 expect(response.status()).toBe(200);
 const page=await response.json() as {items:{id:string;name:string;revision:string}[]};
 const asset=page.items.find(item=>item.name===name);
 expect(asset,name).toBeDefined();
 return asset!;
}

test('revocation clears authorization but preserves and warns about the unsaved draft',async({page,request})=>{
 await connect(page);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await page.getByLabel('Reviewed tags').fill('baseline');
 await page.getByRole('button',{name:'Save annotation',exact:true}).click();
 await expect(page.getByText('Annotation version 1',{exact:true})).toBeVisible();
 await page.getByLabel('Reviewed tags').fill('retained private draft');
 const asset=await assetId(request,'crate.obj');
 const annotation=await (await request.get(service.origin+'/api/v1/assets/'+asset.id+'/annotations',{headers:{Authorization:'Bearer '+service.tokens.admin}})).json() as {reviewer:string};
 const exe=resolve('../Server/target/debug/asset-nexus-server.exe');
 expect(spawnSync(exe,['token','revoke','--state',service.state,'--id',annotation.reviewer],{windowsHide:true}).status).toBe(0);
 await page.getByLabel('Search assets',{exact:true}).fill('picture');
 await expect(page.getByLabel('Admin token',{exact:true})).toBeVisible();
 let warned=false;
 page.once('dialog',async dialog=>{warned=true;await dialog.dismiss();});
 await page.reload({timeout:5000}).catch(()=>{});
 expect(warned).toBe(true);
 expect(await page.evaluate(()=>Object.keys(localStorage))).toEqual([]);
 expect(await page.evaluate(()=>Object.keys(sessionStorage))).toEqual([]);
 expect(page.url()).not.toContain(service.tokens.admin);
 expect(await page.content()).not.toContain(service.tokens.admin);
 const output=join(service.directory,'replacement-admin.txt');
 expect(spawnSync(exe,['token','create','--state',service.state,'--role','admin','--output-file',output],{windowsHide:true}).status).toBe(0);
 await page.getByLabel('Admin token',{exact:true}).fill((await readFile(output,'utf8')).trim());
 await page.getByRole('button',{name:'Connect',exact:true}).click();
 await expect(page.getByLabel('Reviewed tags')).toHaveValue('retained private draft');
});

test('slow detail responses cannot overwrite a newer selection',async({page,request})=>{
 const crate=await assetId(request,'crate.obj');
 const picture=await assetId(request,'picture.png');
 let release!:()=>void;
 const held=new Promise<void>(resolve=>{release=resolve;});
 await page.route('**/api/v1/assets/'+crate.id,async route=>{await held;await route.continue().catch(()=>{});});
 await connect(page);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await expect(page.getByText('Loading selected asset…',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'picture.png',exact:true}).click();
 await expect(page.getByRole('heading',{name:'picture.png',exact:true})).toBeVisible();
 await expect(page.getByTestId('asset-viewer')).toHaveAttribute('data-state','ready');
 await expect(page.getByLabel('Reviewed tags')).toHaveValue('');
 release();
 await page.waitForTimeout(300);
 await expect(page.getByRole('heading',{name:'picture.png',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'crate.obj',exact:true})).toHaveCount(0);
 const detail=page.getByRole('region',{name:'Asset detail'});
 await expect(detail).toContainText(picture.id);
 await expect(detail).not.toContainText(crate.id);
 await expect(page.getByLabel('Reviewed tags')).toHaveValue('');
});

test('unsaved annotation drafts survive cancelled navigation and sign-out prompts',async({page})=>{
 await connect(page);
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await page.getByLabel('Reviewed tags').fill('unsaved-lifetime');
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('Discard the unsaved draft and select another asset?');await dialog.dismiss();});
 await page.getByRole('button',{name:'picture.png',exact:true}).click();
 await expect(page.getByRole('heading',{name:'crate.obj',exact:true})).toBeVisible();
 await expect(page.getByLabel('Reviewed tags')).toHaveValue('unsaved-lifetime');
 page.once('dialog',async dialog=>{expect(dialog.message()).toContain('Discard unsaved drafts and sign out?');await dialog.dismiss();});
 await page.getByRole('button',{name:'Sign out',exact:true}).click();
 await expect(page.getByLabel('Reviewed tags')).toHaveValue('unsaved-lifetime');
 page.once('dialog',dialog=>dialog.accept());
 await page.getByRole('button',{name:'picture.png',exact:true}).click();
 await expect(page.getByRole('heading',{name:'picture.png',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'crate.obj',exact:true}).click();
 await expect(page.getByLabel('Reviewed tags')).toHaveValue('');
});
