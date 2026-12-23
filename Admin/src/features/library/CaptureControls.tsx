import {useEffect,useRef,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {ApiClient,ApiError,type Asset} from '../../api/client';
import {CaptureAction} from '../../components/ui/capture-controls';
import {Button} from '../../components/ui/button';
import {CaptureEvidence} from '../review/ReviewPage';
import {lifecycleErrorMessage} from './assetLifecycle';
import {knownCaptureJobId,rememberCaptureJob} from './captureJobs';
import {RENDERER_VERSION} from '../../viewer/rendererVersion';

export function CaptureControls({api,asset}:{api:ApiClient;asset:Asset}){
 const [jobId,setJobId]=useState(knownCaptureJobId(asset)??'');
 const key=useRef<string|undefined>(undefined),cancelKey=useRef<string|undefined>(undefined);
 const cache=useQueryClient();
 const query=useQuery({queryKey:['capture',jobId],queryFn:({signal})=>api.capture(jobId,signal),enabled:!!jobId,refetchInterval:query=>query.state.data&&['queued','running'].includes(query.state.data.status)?1000:false});
 useEffect(()=>{if(jobId&&query.data?.status==='succeeded'){void cache.invalidateQueries({queryKey:['assets']});void cache.invalidateQueries({queryKey:['asset',asset.id]});}},[jobId,query.data?.status,asset.id,cache]);
 const create=useMutation({mutationFn:()=>{key.current??=crypto.randomUUID();return api.requestCapture(asset,key.current);},onSuccess:job=>{key.current=undefined;cancelKey.current=undefined;rememberCaptureJob(asset,job.id);cache.setQueryData(['capture',job.id],job);setJobId(job.id);},onError:error=>{if(error instanceof ApiError)key.current=undefined;}});
 const cancel=useMutation({mutationFn:()=>{cancelKey.current??=crypto.randomUUID();return api.cancelCapture(jobId,cancelKey.current);},onSuccess:job=>cache.setQueryData(['capture',job.id],job),onError:error=>{if(error instanceof ApiError)cancelKey.current=undefined;}});
 const active=!!query.data&&['queued','running'].includes(query.data.status);
 const blend=asset.extension.toLowerCase()==='blend';
 const archived=!!asset.archivedAt;
 const supported=!archived&&['obj','fbx','png','jpg','jpeg'].includes(asset.extension.toLowerCase())&&asset.available;
 const createError=create.error&&create.error instanceof ApiError&&create.error.code==='ARCHIVED'?lifecycleErrorMessage(create.error,'capture'):create.error?create.error.message+' A local worker and capture build are required.':'';
 const outdated=query.data?.status==='succeeded'&&query.data.manifest&&query.data.manifest.rendererVersion!==RENDERER_VERSION;
 return <section className="section-heading" aria-label="Capture jobs"><h3>Saved visual evidence</h3><CaptureAction supported={supported} pending={create.isPending} active={active} onCapture={()=>create.mutate()} onCancel={()=>cancel.mutate()}/>{archived&&<p>Capture is unavailable for archived assets. Restore the asset before requesting new captures. Manual annotations remain available.</p>}{!archived&&!supported&&<p>{blend?'Browser capture is unavailable for .blend assets; Unity import converts them. Manual annotations remain available.':'This format has no supported visual capture; manual annotations remain available.'}</p>}{supported&&asset.type==='model'&&<p>Capture asset again to refresh the saved preview and library thumbnail for this revision. Old captures stay saved. For several models at once, select them and use Capture assets.</p>}{createError&&<p role="alert">{createError}</p>}{cancel.error&&<p role="alert">{cancel.error.message}</p>}{outdated&&<p role="status">This saved capture used an older renderer ({query.data?.manifest?.rendererVersion}); capture again to refresh it. Old evidence files are kept.</p>}{query.data&&<p role="status">Capture {query.data.status}{query.data.errorCode?': '+query.data.errorCode:''}</p>}{query.data?.status==='succeeded'&&<CaptureEvidence api={api} id={jobId}/>}</section>;
}

export function RescanControls({api}:{api:ApiClient}){
 const [id,setId]=useState('');
 const key=useRef<string|undefined>(undefined),handled=useRef('');
 const cache=useQueryClient();
 const query=useQuery({queryKey:['rescan',id],queryFn:({signal})=>api.rescanStatus(id,signal),enabled:!!id,refetchInterval:query=>query.state.data&&['queued','running'].includes(query.state.data.status)?1000:false});
 const mutation=useMutation({mutationFn:()=>{key.current??=crypto.randomUUID();return api.rescan(key.current);},onSuccess:job=>{key.current=undefined;setId(job.id);},onError:error=>{if(error instanceof ApiError)key.current=undefined;}});
 useEffect(()=>{if(query.data?.status==='succeeded'&&handled.current!==query.data.id){handled.current=query.data.id;for(const queryKey of [['assets'],['asset'],['annotations'],['suggestions']])void cache.invalidateQueries({queryKey});}},[query.data,cache]);
 const active=mutation.isPending||!!query.data&&['queued','running'].includes(query.data.status);
 return <div><Button variant="outline" disabled={active} onClick={()=>mutation.mutate()}>Rescan folder</Button>{mutation.error&&<p role="alert">{mutation.error.message}</p>}{query.data&&<p role="status">Rescan {query.data.status}: {query.data.count} assets{query.data.errorCode?' · '+query.data.errorCode+'; previous generation retained.':''}</p>}</div>;
}
