import * as THREE from 'three';
import { OBJLoader } from 'three/addons/loaders/OBJLoader.js';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';

const PLACEHOLDER_DATA_URI='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
const TEXTURE_LOAD_TIMEOUT_MS=10_000;
const NEUTRAL_COLOR='#999080';
const NEUTRAL_ROUGHNESS=.8;

export type CompanionItem={path:string;url:string;sizeBytes:number};
export type CompanionRole='base'|'normal'|'roughness'|'metalness';

export function validateDimensions(width:number,height:number){if(!Number.isInteger(width)||!Number.isInteger(height)||width<1||height<1||width>4096||height>4096||width*height>16_000_000)throw new Error('Image exceeds decoded pixel budget.');return {width,height};}
export function dimensions(bytes:Uint8Array,extension:string){
 const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
 if(extension==='png'&&bytes.length>=24&&[137,80,78,71,13,10,26,10].every((v,i)=>bytes[i]===v))return validateDimensions(view.getUint32(16),view.getUint32(20));
 if(['jpg','jpeg'].includes(extension)&&bytes[0]===255&&bytes[1]===216){let p=2;while(p+4<=bytes.length){if(bytes[p]!==255)throw new Error('Invalid JPEG markers.');const marker=bytes[p+1];const length=view.getUint16(p+2);if(length<2||p+2+length>bytes.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)&&length>=7)return validateDimensions(view.getUint16(p+7),view.getUint16(p+5));p+=length+2;}}
 throw new Error('Invalid image header.');
}
export function validateScene(object:THREE.Object3D){let triangles=0;object.traverse(child=>{if(child instanceof THREE.Mesh){const positions=child.geometry.getAttribute('position');triangles+=(child.geometry.index?.count??positions?.count??0)/3;}});if(!Number.isFinite(triangles)||triangles<1||triangles>1_000_000)throw new Error('Scene is empty or exceeds triangle budget.');return triangles;}

function hasUnsafeCharacters(value:string){
 for(let index=0;index<value.length;index++){
  const code=value.charCodeAt(index);
  if(code<32||code===127)return true;
 }
 return false;
}

function isSafeCompanionPath(path:string){
 if(!path||hasUnsafeCharacters(path))return false;
 if(path.includes('\\')||path.includes(':')||path.startsWith('/')||path.endsWith('/'))return false;
 return path.split('/').every(segment=>segment.length>0&&segment!=='.'&&segment!=='..');
}

function companionUrl(assetId:string,path:string){
 return '/files/'+assetId+'/companions/'+path.split('/').map(encodeURIComponent).join('/');
}

async function loadCompanionManifest(assetId:string,signal:AbortSignal):Promise<CompanionItem[]>{
 const response=await fetch('/files/'+assetId+'/companions',{signal});
 if(response.status===404)return [];
 if(!response.ok)throw new Error('Companion manifest unavailable.');
 let payload:unknown;
 try{
  payload=await response.json();
 }catch{
  throw new Error('Invalid companion manifest.');
 }
 if(!payload||typeof payload!=='object'||!Array.isArray((payload as {items?:unknown}).items))throw new Error('Invalid companion manifest.');
 const items:CompanionItem[]=[];
 const seen=new Set<string>();
 for(const raw of (payload as {items:unknown[]}).items){
  if(!raw||typeof raw!=='object')continue;
  const path=(raw as {path?:unknown}).path;
  if(typeof path!=='string'||!isSafeCompanionPath(path))continue;
  const key=path.toLowerCase();
  if(seen.has(key))continue;
  const rawSize=(raw as {sizeBytes?:unknown}).sizeBytes;
  const sizeBytes=typeof rawSize==='number'&&Number.isFinite(rawSize)&&rawSize>=0?rawSize:0;
  seen.add(key);
  items.push({path,url:companionUrl(assetId,path),sizeBytes});
 }
 return items;
}

function normalizeReference(reference:string){
 let normalized=reference.replace(/\\/g,'/');
 while(normalized.startsWith('./'))normalized=normalized.slice(2);
 return normalized;
}

function basename(path:string){
 const slash=path.lastIndexOf('/');
 return slash>=0?path.slice(slash+1):path;
}

function stripExtension(path:string){
 const slash=path.lastIndexOf('/');
 const dot=path.lastIndexOf('.');
 return dot>slash+1?path.slice(0,dot):path;
}

function uniqueByPath(matches:CompanionItem[]){
 if(matches.length!==1)return undefined;
 return matches.slice().sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0)[0];
}

export function matchCompanionPath(items:readonly CompanionItem[],reference:string):CompanionItem|undefined{
 const normalized=normalizeReference(reference);
 const lower=normalized.toLowerCase();
 for(const item of items)if(item.path.toLowerCase()===lower)return item;
 const noExtension=stripExtension(lower);
 const byNoExtension=items.filter(item=>stripExtension(item.path.toLowerCase())===noExtension);
 const uniqueNoExtension=uniqueByPath(byNoExtension);
 if(uniqueNoExtension)return uniqueNoExtension;
 const referenceBase=basename(lower);
 const referenceBaseStem=stripExtension(referenceBase);
 const byBasename=items.filter(item=>{
  const itemBase=basename(item.path.toLowerCase());
  const itemStem=stripExtension(itemBase);
  return itemBase===referenceBase||itemStem===referenceBase||itemBase===referenceBaseStem||itemStem===referenceBaseStem;
 });
 return uniqueByPath(byBasename);
}

const IMAGE_EXTENSIONS=new Set(['png','jpg','jpeg']);
const ROLE_KEYWORDS:Record<CompanionRole,string[]>={
 base:['base_color','basecolor','albedo','diffuse','color'],
 normal:['normal','nrm','bump'],
 roughness:['roughness','rough'],
 metalness:['metallic','metalness','metal'],
};
const BASE_EXCLUSIONS=['normal','rough','metal','ao','emissive','opacity','height'];

function containsKeyword(stem:string,keyword:string){
 if(keyword==='ao')return /(?:^|[^a-z0-9])ao(?:[^a-z0-9]|$)/.test(stem);
 return stem.includes(keyword);
}

function companionImageStem(path:string){
 const base=basename(path).toLowerCase();
 const dot=base.lastIndexOf('.');
 if(dot<1)return undefined;
 const extension=base.slice(dot+1);
 if(!IMAGE_EXTENSIONS.has(extension))return undefined;
 return base.slice(0,dot);
}

export function pickCompanionByRole(items:readonly CompanionItem[],role:CompanionRole):CompanionItem|undefined{
 const candidates=items.filter(item=>{
  const stem=companionImageStem(item.path);
  if(stem===undefined)return false;
  if(role==='base'&&BASE_EXCLUSIONS.some(keyword=>containsKeyword(stem,keyword)))return false;
  return ROLE_KEYWORDS[role].some(keyword=>stem.includes(keyword));
 });
 return uniqueByPath(candidates);
}

async function awaitWithDeadline<T>(work:Promise<T>,signal:AbortSignal,timeoutMs:number,timeoutMessage:string):Promise<T>{
 if(signal.aborted)throw new Error('Canceled.');
 let timer:ReturnType<typeof setTimeout>|undefined;
 let onAbort:(()=>void)|undefined;
 try{
  return await Promise.race([
   work,
   new Promise<never>((_,reject)=>{
    timer=setTimeout(()=>reject(new Error(timeoutMessage)),timeoutMs);
   }),
   new Promise<never>((_,reject)=>{
    onAbort=()=>reject(new Error('Canceled.'));
    signal.addEventListener('abort',onAbort,{once:true});
   }),
  ]);
 }finally{
  if(timer!==undefined)clearTimeout(timer);
  if(onAbort)signal.removeEventListener('abort',onAbort);
 }
}

function textureImageBitmap(texture:THREE.Texture){
 const image=texture.image as unknown;
 if(typeof ImageBitmap!=='undefined'&&image instanceof ImageBitmap)return image;
 return undefined;
}

function disposeTextures(textures:Set<THREE.Texture>){
 const bitmaps=new Set<ImageBitmap>();
 for(const texture of textures){
  const bitmap=textureImageBitmap(texture);
  if(bitmap)bitmaps.add(bitmap);
  texture.dispose();
 }
 for(const bitmap of bitmaps){
  try{
   bitmap.close();
  }catch{
   /* Already closed or detached. */
  }
 }
}

function disposeSourceMaterial(source:THREE.Material,reused:Set<THREE.Texture>){
 const owned=new Set<THREE.Texture>();
 for(const value of Object.values(source))if(value instanceof THREE.Texture&&!reused.has(value))owned.add(value);
 disposeTextures(owned);
 source.dispose();
}

function normalizeModel(model:THREE.Object3D){
 validateScene(model);model.updateMatrixWorld(true);const bounds=new THREE.Box3().setFromObject(model);if(bounds.isEmpty())throw new Error('No renderable geometry.');const center=bounds.getCenter(new THREE.Vector3());const size=bounds.getSize(new THREE.Vector3());const scale=1.4/Math.max(size.x,size.y,size.z);if(!Number.isFinite(scale))throw new Error('Invalid scene bounds.');
 // Normalize on a wrapper so the source file's own root rotation/scale/position stay intact.
 const normalized=new THREE.Group();normalized.add(model);normalized.scale.setScalar(scale);normalized.position.copy(center).multiplyScalar(-scale);
 return normalized;
}

function materialProperty(material:THREE.Material,key:string):unknown{
 return (material as unknown as Record<string,unknown>)[key];
}

function validLoadedTexture(value:unknown):THREE.Texture|undefined{
 if(!(value instanceof THREE.Texture))return undefined;
 const image=value.image as {src?:unknown}|undefined;
 if(!image)return undefined;
 if(typeof image.src==='string'&&image.src===PLACEHOLDER_DATA_URI)return undefined;
 if(typeof HTMLImageElement!=='undefined'&&image instanceof HTMLImageElement&&(!image.complete||image.naturalWidth===0))return undefined;
 return value;
}

async function loadCompanionTexture(url:string,colorSpace:THREE.ColorSpace,signal:AbortSignal):Promise<THREE.Texture|undefined>{
 try{
  const texture=await awaitWithDeadline(new THREE.TextureLoader().loadAsync(url),signal,TEXTURE_LOAD_TIMEOUT_MS,'Texture loading timed out.');
  texture.colorSpace=colorSpace;
  texture.needsUpdate=true;
  return texture;
 }catch{
  if(signal.aborted)throw new Error('Canceled.');
  return undefined;
 }
}

async function convertFbxMaterials(root:THREE.Object3D,companions:CompanionItem[],signal:AbortSignal):Promise<boolean>{
 const meshes:THREE.Mesh[]=[];
 const sourceMaterials=new Set<THREE.Material>();
 root.traverse(child=>{
  if(child instanceof THREE.Mesh){
   meshes.push(child);
   for(const material of Array.isArray(child.material)?child.material:[child.material])if(material)sourceMaterials.add(material);
  }
 });
 let allHaveBase=sourceMaterials.size>0;
 const replacements=new Map<THREE.Material,THREE.MeshStandardMaterial>();
 const loadedTextures=new Map<string,Promise<THREE.Texture|undefined>>();
 const loadRole=(role:CompanionRole)=>{
  const item=pickCompanionByRole(companions,role);
  if(!item)return Promise.resolve(undefined);
  let pending=loadedTextures.get(item.url);
  if(!pending){
   pending=loadCompanionTexture(item.url,role==='base'?THREE.SRGBColorSpace:THREE.NoColorSpace,signal);
   loadedTextures.set(item.url,pending);
  }
  return pending;
 };
 for(const source of sourceMaterials){
  const sourceMap=validLoadedTexture(materialProperty(source,'map'));
  const baseMap=sourceMap??await loadRole('base');
  if(!baseMap){
   allHaveBase=false;
   replacements.set(source,new THREE.MeshStandardMaterial({color:NEUTRAL_COLOR,roughness:NEUTRAL_ROUGHNESS,side:THREE.DoubleSide}));
   disposeSourceMaterial(source,new Set());
   continue;
  }
  const sourceNormal=validLoadedTexture(materialProperty(source,'normalMap'));
  const sourceRoughness=validLoadedTexture(materialProperty(source,'roughnessMap'));
  const sourceMetalness=validLoadedTexture(materialProperty(source,'metalnessMap'));
  const sourceEmissive=validLoadedTexture(materialProperty(source,'emissiveMap'));
  const [normalMap,roughnessMap,metalnessMap]=await Promise.all([
   sourceNormal?Promise.resolve(sourceNormal):loadRole('normal'),
   sourceRoughness?Promise.resolve(sourceRoughness):loadRole('roughness'),
   sourceMetalness?Promise.resolve(sourceMetalness):loadRole('metalness'),
  ]);
  baseMap.colorSpace=THREE.SRGBColorSpace;baseMap.needsUpdate=true;
  if(normalMap){normalMap.colorSpace=THREE.NoColorSpace;normalMap.needsUpdate=true;}
  if(roughnessMap){roughnessMap.colorSpace=THREE.NoColorSpace;roughnessMap.needsUpdate=true;}
  if(metalnessMap){metalnessMap.colorSpace=THREE.NoColorSpace;metalnessMap.needsUpdate=true;}
  if(sourceEmissive){sourceEmissive.colorSpace=THREE.SRGBColorSpace;sourceEmissive.needsUpdate=true;}
  const sourceColor=materialProperty(source,'color');
  const sourceEmissiveColor=materialProperty(source,'emissive');
  const standard=new THREE.MeshStandardMaterial({
   color:sourceColor instanceof THREE.Color?sourceColor.clone():new THREE.Color('#ffffff'),
   transparent:source.transparent,
   opacity:source.opacity,
   alphaTest:source.alphaTest,
   side:THREE.DoubleSide,
   roughness:NEUTRAL_ROUGHNESS,
   metalness:metalnessMap?0.2:0,
   map:baseMap,
   normalMap:normalMap??null,
   roughnessMap:roughnessMap??null,
   metalnessMap:metalnessMap??null,
   emissiveMap:sourceEmissive??null,
  });
  standard.name=source.name;
  if(sourceEmissive&&sourceEmissiveColor instanceof THREE.Color)standard.emissive.copy(sourceEmissiveColor);
  const reused=new Set<THREE.Texture>([baseMap]);
  if(normalMap)reused.add(normalMap);
  if(roughnessMap)reused.add(roughnessMap);
  if(metalnessMap)reused.add(metalnessMap);
  if(sourceEmissive)reused.add(sourceEmissive);
  replacements.set(source,standard);
  disposeSourceMaterial(source,reused);
 }
 for(const mesh of meshes){
  if(Array.isArray(mesh.material))mesh.material=mesh.material.map(material=>replacements.get(material)??material);
  else mesh.material=replacements.get(mesh.material)??mesh.material;
 }
 return allHaveBase;
}

async function loadFbxAsset(bytes:Uint8Array,assetId:string,signal:AbortSignal):Promise<THREE.Object3D>{
 const companions=await loadCompanionManifest(assetId,signal);
 if(signal.aborted)throw new Error('Canceled.');
 const manager=new THREE.LoadingManager();
 const unresolved=new Set<string>();
 let pending=0;
 let resolveIdle:(()=>void)|undefined;
 const idle=new Promise<void>(resolve=>{resolveIdle=resolve;});
 const originalStart=manager.itemStart.bind(manager);
 const originalEnd=manager.itemEnd.bind(manager);
 manager.itemStart=url=>{pending+=1;originalStart(url);};
 manager.itemEnd=url=>{pending=Math.max(0,pending-1);originalEnd(url);if(pending===0)resolveIdle?.();};
 manager.setURLModifier(url=>{
  if(url.startsWith('blob:')||url.startsWith('data:'))return url;
  const matched=matchCompanionPath(companions,url);
  if(matched)return matched.url;
  unresolved.add(url);
  return PLACEHOLDER_DATA_URI;
 });
 const model=new FBXLoader(manager).parse(bytes.buffer as ArrayBuffer,'');
 if(pending>0)await awaitWithDeadline(idle,signal,TEXTURE_LOAD_TIMEOUT_MS,'Texture loading timed out.');
 if(signal.aborted)throw new Error('Canceled.');
 const normalized=normalizeModel(model);
 const complete=await convertFbxMaterials(normalized,companions,signal);
 normalized.userData.warnings=complete?[]:['materialsIncomplete'];
 normalized.userData.unresolvedTextures=[...unresolved];
 return normalized;
}

export async function loadAsset(assetId:string,extension:string,signal:AbortSignal):Promise<THREE.Object3D>{
 if(!['obj','fbx','png','jpg','jpeg'].includes(extension)||!/^[-a-f0-9]{36}$/.test(assetId))throw new Error('Unsupported visual capture format.');
 const response=await fetch('/files/'+assetId+'.'+extension,{signal});if(!response.ok)throw new Error('Asset bytes unavailable or revision changed.');
 const bytes=new Uint8Array(await response.arrayBuffer());if(signal.aborted)throw new Error('Canceled.');
 if(['png','jpg','jpeg'].includes(extension)){
  const {width,height}=dimensions(bytes,extension);const image=await createImageBitmap(new Blob([bytes]));if(signal.aborted){image.close();throw new Error('Canceled.');}
  const texture=new THREE.Texture(image);texture.colorSpace=THREE.SRGBColorSpace;texture.needsUpdate=true;
  const model=new THREE.Mesh(new THREE.PlaneGeometry(width/Math.max(width,height)*1.4,height/Math.max(width,height)*1.4),new THREE.MeshBasicMaterial({map:texture,side:THREE.DoubleSide,toneMapped:false}));model.userData.warnings=[];
  return model;
 }
 if(extension==='obj'){
  const manager=new THREE.LoadingManager();
  // Never fetch companion resources: satisfy loader texture requests with an in-memory
  // placeholder so geometry still renders with the neutral fallback material below.
  manager.setURLModifier(url=>{void url;return PLACEHOLDER_DATA_URI;});
  const model=normalizeModel(new OBJLoader(manager).parse(new TextDecoder().decode(bytes)));
  model.traverse(child=>{if(child instanceof THREE.Mesh){for(const material of Array.isArray(child.material)?child.material:[child.material]){if('map' in material&&material.map instanceof THREE.Texture)material.map.dispose();material.dispose();}child.material=new THREE.MeshStandardMaterial({color:NEUTRAL_COLOR,roughness:NEUTRAL_ROUGHNESS,side:THREE.DoubleSide});}});
  model.userData.warnings=['materialsIncomplete'];
  return model;
 }
 return loadFbxAsset(bytes,assetId,signal);
}

export function dispose(object:THREE.Object3D){
 const geometries=new Set<THREE.BufferGeometry>();
 const materials=new Set<THREE.Material>();
 const textures=new Set<THREE.Texture>();
 object.traverse(child=>{
  if(child instanceof THREE.Mesh){
   geometries.add(child.geometry);
   for(const material of Array.isArray(child.material)?child.material:[child.material]){
    if(!material)continue;
    materials.add(material);
    for(const value of Object.values(material))if(value instanceof THREE.Texture)textures.add(value);
   }
  }
 });
 disposeTextures(textures);
 for(const material of materials)material.dispose();
 for(const geometry of geometries)geometry.dispose();
}
