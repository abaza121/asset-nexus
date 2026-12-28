import { useEffect, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { loadAsset, dispose } from './loaders';
import { cameras, presets, viewport, type PresetName, type View } from './presets';
import { RENDERER_VERSION } from './rendererVersion';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
function Scene({object,view,onReady}:{object:THREE.Object3D;view:View;onReady:()=>void}) {
 const {camera,gl,invalidate}=useThree();const frames=useRef(0);
 useEffect(()=>{
  camera.position.fromArray(cameras[view]);camera.lookAt(0,0,0);camera.updateProjectionMatrix();frames.current=0;
  const controls=new OrbitControls(camera,gl.domElement);
  controls.target.set(0,0,0);
  controls.update();
  // Demand mode: only a camera view change, an orbit interaction or a resize redraws.
  const redraw=()=>invalidate();
  controls.addEventListener('change',redraw);
  invalidate(3);
  return()=>{controls.removeEventListener('change',redraw);controls.dispose();};
 },[camera,gl,view,invalidate]);
 useFrame(()=>{frames.current++;if(frames.current===3)onReady();});
 return <><color attach="background" args={['#e7e5df']}/><ambientLight intensity={1.4}/><directionalLight position={[4,6,2]} intensity={2.2}/><primitive object={object}/></>;
}
export function AssetViewer({assetId,extension,relativePath,origin}:{assetId:string;extension:string;relativePath?:string;origin?:'upload'|'scan'}) {
 const kind=extension.toLowerCase();
 const blend=kind==='blend';
 const preset:PresetName=['png','jpg','jpeg'].includes(kind)?'image-v1':'model-v1';
 const [object,setObject]=useState<THREE.Object3D|null>(null);const [error,setError]=useState('');const [ready,setReady]=useState(false);const [view,setView]=useState<View>(preset==='model-v1'?'isometric':'image');
 useEffect(()=>{
  if(blend){setObject(null);setError('');setReady(false);return;}
  const abort=new AbortController();let loaded:THREE.Object3D|undefined;setObject(null);setError('');setReady(false);
  async function load(){try{
   const model=await loadAsset(assetId,kind,abort.signal,{relativePath,origin});loaded=model;
   if(!abort.signal.aborted)setObject(model);
  }catch(error){if(!abort.signal.aborted)setError(error instanceof Error?error.message:'Preview failed.');}}
  void load();return()=>{abort.abort();if(loaded)dispose(loaded);};},[assetId,kind,blend,relativePath,origin]);
 const state=blend?'placeholder':error?'error':ready?'ready':'loading';
 return <section aria-label="Asset preview"><div data-testid="asset-viewer" data-state={state} data-preset={preset} data-viewport={JSON.stringify(viewport)} data-view={view} data-camera={JSON.stringify(cameras[view])} data-renderer={RENDERER_VERSION} data-warnings={JSON.stringify(object?.userData.warnings??[])} data-material-warnings={JSON.stringify(object?.userData.materialWarnings??[])} style={{width:'100%',maxWidth:viewport.width,aspectRatio:viewport.width+'/'+viewport.height,background:'#e7e5df'}}>{blend?<div role="status" style={{height:'100%',display:'flex',flexDirection:'column',alignItems:'center',justifyContent:'center',gap:'.5rem',padding:'1rem',textAlign:'center'}}><p>Browser 3D preview is unavailable for .blend files.</p><p>Unity import converts the original .blend model to FBX and extracts its textures.</p><a href={'/files/'+assetId+'.'+kind} download={assetId+'.'+kind}>Download original .blend file</a></div>:object?<Canvas dpr={viewport.dpr} frameloop="demand" camera={{fov:35,near:.01,far:100}} gl={{preserveDrawingBuffer:true,antialias:true,toneMapping:THREE.NoToneMapping,outputColorSpace:THREE.SRGBColorSpace}}><Scene object={object} view={view} onReady={()=>setReady(true)}/></Canvas>:<p role="status">{error||'Loading asset…'}</p>}</div>{!blend&&<div aria-label="Camera views">{(presets[preset].views as readonly View[]).map(name=><button key={name} type="button" onClick={()=>{if(view!==name){setReady(false);setView(name);}}}>{name[0].toUpperCase()+name.slice(1)}</button>)}</div>}{blend?<p>The original .blend file stays unchanged on the server; this browser view does not parse .blend data or fetch external resources.</p>:object&&preset==='model-v1'?((object.userData.materialWarnings as string[]|undefined)?.length?<div role="status" aria-label="Material warnings"><p>Material warnings:</p><ul>{((object.userData.materialWarnings as string[]).map(warning=><li key={warning}>{warning}</li>))}</ul></div>:<p>Materials loaded without warnings.</p>):<p>Preview rendered at fixed viewport.</p>}</section>;
}
