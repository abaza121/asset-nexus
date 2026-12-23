import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdtemp, mkdir, copyFile, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, resolve, join, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
const ADMIN_ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const WORKSPACE_ROOT=resolve(ADMIN_ROOT,'..');
export type Service = { origin:string; directory:string; root:string; state:string; tokens:Record<string,string>; process:ChildProcess; stop:()=>Promise<void>;restart:()=>Promise<void> };
export type StartServiceOptions = { beforeStart?: (directory: string, root: string) => Promise<void> };
export async function startService(options: StartServiceOptions = {}):Promise<Service> {
 const directory=await mkdtemp(join(tmpdir(),'asset-nexus-e2e-'));
 const root=join(directory,'root'),state=join(directory,'state');await mkdir(root);
 await writeFile(join(directory,'owned-fixture'),'Asset Nexus disposable test');
 await copyFile(resolve(WORKSPACE_ROOT,'Package/Samples~/HostedCatalog/files/demo_crate.obj'),join(root,'crate.obj'));
 await copyFile(resolve(WORKSPACE_ROOT,'Package/Tests/Editor/Fixtures/basic-textured.fbx'),join(root,'triangle.fbx'));
 await copyFile(resolve(WORKSPACE_ROOT,'Package/Samples~/HostedCatalog/previews/demo_crate.png'),join(root,'picture.png'));
 if(options.beforeStart) await options.beforeStart(directory,root);
 const executable=resolve(WORKSPACE_ROOT,'Server/target/debug/asset-nexus-server.exe');const tokens:Record<string,string>={};
 for(const role of ['admin','agent','capture-worker']) {const path=join(directory,role+'.txt');const result=spawnSync(executable,['token','create','--state',state,'--role',role,'--output-file',path],{windowsHide:true});if(result.status!==0) throw new Error('Fixture token creation failed');tokens[role]=await readFile(path,'utf8');}
 async function launch(port:number){
  const child=spawn(executable,['serve','--root',root,'--state',state,'--port',String(port),'--admin-dist',resolve(ADMIN_ROOT,'dist')],{windowsHide:true,stdio:['ignore','pipe','pipe']});
  const origin=await new Promise<string>((ok,fail)=>{let output='';const timer=setTimeout(()=>{child.kill();fail(new Error('Fixture server startup timed out'));},10000);child.once('exit',()=>{clearTimeout(timer);fail(new Error('Fixture server exited'));});child.stdout.on('data',chunk=>{output+=String(chunk);const match=output.match(/Listening on (http:\/\/127\.0\.0\.1:\d+)/);if(match){clearTimeout(timer);ok(match[1]);}});});return {child,origin};
 }
 async function terminate(child:ChildProcess){if(child.exitCode!==null||child.signalCode!==null)return;child.kill();await new Promise<void>(ok=>{if(child.exitCode!==null||child.signalCode!==null){ok();return;}child.once('exit',()=>ok());});}
 const running=await launch(0);
 const service:Service={origin:running.origin,directory,root,state,tokens,process:running.child,
  restart:async()=>{const port=Number(new URL(service.origin).port);await terminate(service.process);const next=await launch(port);service.process=next.child;service.origin=next.origin;},
  stop:async()=>{await terminate(service.process);if(resolve(directory).startsWith(resolve(tmpdir())+sep+'asset-nexus-e2e-')&&await readFile(join(directory,'owned-fixture'),'utf8')==='Asset Nexus disposable test')await rm(directory,{recursive:true});}
 };return service;
}
