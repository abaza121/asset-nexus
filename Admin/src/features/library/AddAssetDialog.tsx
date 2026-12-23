import {useEffect,useRef,useState} from 'react';
import {ApiClient,type Asset} from '../../api/client';
import {AddAssetControls} from '../../components/ui/add-asset-controls';
import {Button} from '../../components/ui/button';

const ASSET_LIMIT=150*1024*1024;
const primaryPattern=/\.(obj|fbx|blend|png|jpe?g|tga|wav|mp3|ogg)$/i;
const modelPattern=/\.(obj|fbx|blend)$/i;
const blendPattern=/\.blend$/i;
const imageCompanionPattern=/\.(png|jpg|jpeg|tga)$/i;
const companionPattern=/\.(png|jpg|jpeg|tga|mtl)$/i;

type Intent={file:File;companions:File[];key:string};
let retained:Intent|undefined;

function validate(file:File|undefined,companions:File[]){
 if(!file)return companions.length>0?{blocked:true,error:'Companion files are only allowed with an OBJ, FBX or BLEND asset file.'}:{blocked:false,error:''};
 if(!primaryPattern.test(file.name))return {blocked:true,error:'Unsupported file type. Choose OBJ, FBX, BLEND, PNG, JPG, JPEG, TGA, WAV, MP3 or OGG.'};
 if(file.size>ASSET_LIMIT)return {blocked:true,error:'File is larger than the 150 MiB asset limit. Choose a smaller file.'};
 if(companions.length>0){
  if(!modelPattern.test(file.name))return {blocked:true,error:'Companion files are only allowed with an OBJ, FBX or BLEND asset file.'};
  if(companions.some(companion=>!companionPattern.test(companion.name)))return {blocked:true,error:'Unsupported companion file type. Choose PNG, JPG, JPEG, TGA or MTL.'};
  if(blendPattern.test(file.name)&&companions.some(companion=>!imageCompanionPattern.test(companion.name)))return {blocked:true,error:'BLEND companion files must be PNG, JPG, JPEG or TGA images.'};
  if(companions.length+1>64)return {blocked:true,error:'Too many files. Choose at most 64 files including the asset file.'};
  const aggregate=companions.reduce((total,companion)=>total+companion.size,file.size);
  if(aggregate>ASSET_LIMIT)return {blocked:true,error:'Combined files are larger than the 150 MiB limit. Choose smaller files.'};
 }
 return {blocked:false,error:''};
}

export function AddAssetDialog({api,onAdded}:{api:ApiClient;onAdded:(asset:Asset)=>void}){
 const [open,setOpen]=useState(false),[file,setFile]=useState<File|undefined>(retained?.file),[companions,setCompanions]=useState<File[]>(retained?.companions??[]),[error,setError]=useState(''),[blocked,setBlocked]=useState(false),[pending,setPending]=useState(false),[progress,setProgress]=useState(0);
 const abort=useRef<AbortController|undefined>(undefined);
 const companionInput=useRef<HTMLInputElement>(null);
 const mounted=useRef(true);
 useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;abort.current?.abort();};},[]);
 function applySelection(nextFile:File|undefined,nextCompanions:File[]){
  setFile(nextFile);setCompanions(nextCompanions);
  const validation=validate(nextFile,nextCompanions);
  setBlocked(validation.blocked);setError(validation.error);
  retained=nextFile?{file:nextFile,companions:nextCompanions,key:crypto.randomUUID()}:undefined;
 }
 function choosePrimary(next:File|undefined){applySelection(next,next?companions:[]);}
 function chooseCompanions(next:File[]){applySelection(file,next);}
 function clearCompanions(){if(companionInput.current)companionInput.current.value='';applySelection(file,[]);}
 async function upload(){
  if(!retained||!file||blocked)return;
  setPending(true);setProgress(0);setError('');setBlocked(false);
  const controller=new AbortController();abort.current=controller;
  try{
   const asset=await api.upload(file,retained.key,controller.signal,value=>{if(mounted.current)setProgress(value);},retained.companions.map(companion=>({file:companion,path:companion.name})));
   retained=undefined;
   if(mounted.current){setFile(undefined);setCompanions([]);setOpen(false);onAdded(asset);}
  }catch(error){
   if(mounted.current)setError(error instanceof Error?error.message:'Upload failed; retain this intent for reconciliation.');
  }finally{if(mounted.current)setPending(false);}
 }
 const companionBytes=companions.reduce((total,companion)=>total+companion.size,0);
 return <AddAssetControls open={open} onOpenChange={value=>{if(!value&&pending)abort.current?.abort();setOpen(value);}}><div className="form-stack">
  <label>Asset file<input type="file" accept=".obj,.fbx,.blend,.png,.jpg,.jpeg,.tga,.wav,.mp3,.ogg" disabled={pending} onChange={event=>choosePrimary(event.target.files?.[0])}/></label>
  {file&&<p>{file.name} · {file.size} bytes</p>}
  <label>Companion files<input ref={companionInput} type="file" accept=".png,.jpg,.jpeg,.tga,.mtl" multiple disabled={pending} aria-describedby="companion-files-description" onChange={event=>chooseCompanions(Array.from(event.target.files??[]))}/></label>
  <p id="companion-files-description">Optional separate model textures or materials (PNG, JPG, JPEG, TGA or MTL) for OBJ, FBX or BLEND uploads. MTL is allowed only for OBJ.</p>
  {companions.length>0&&<><ul aria-label="Selected companions">{companions.map((companion,index)=><li key={companion.name+'-'+index}>{companion.name} · {companion.size} bytes</li>)}</ul><p>{companions.length} companion {companions.length===1?'file':'files'} · {companionBytes} bytes</p><Button type="button" variant="outline" disabled={pending} onClick={clearCompanions}>Clear companion files</Button></>}
  {pending&&<><progress value={progress} max={100} aria-label="Upload progress"/><p role="status">Uploading {progress}%</p></>}
  {error&&<p role="alert">{error}</p>}
  <div className="actions"><Button disabled={!file||pending||blocked} onClick={()=>void upload()}>{error&&!blocked?'Retry same upload':'Upload asset'}</Button>{pending&&<Button variant="outline" onClick={()=>abort.current?.abort()}>Cancel upload</Button>}</div>
 </div></AddAssetControls>;
}
