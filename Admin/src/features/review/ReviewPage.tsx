import {useEffect,useRef,useState} from 'react';
import {useMutation,useQuery,useQueryClient} from '@tanstack/react-query';
import {ApiClient,type Suggestion,type Asset,type Annotation} from '../../api/client';
import {ReviewControls} from '../../components/ui/review-controls';
import {Button} from '../../components/ui/button';

function EvidenceImage({api,id,view}:{api:ApiClient;id:string;view:string}){
 const [url,setUrl]=useState(''),[error,setError]=useState('');
 useEffect(()=>{
  const abort=new AbortController();let owned='';
  void api.evidence(id,view,abort.signal).then(blob=>{if(!abort.signal.aborted){owned=URL.createObjectURL(blob);setUrl(owned);}}).catch(()=>{if(!abort.signal.aborted)setError('Saved evidence unavailable.');});
  return ()=>{abort.abort();if(owned)URL.revokeObjectURL(owned);};
 },[api,id,view]);
 return url?<img src={url} alt={'Capture '+view} style={{width:'100%',maxWidth:360}}/>:<p>{error||'Loading '+view+' evidence…'}</p>;
}

export function CaptureEvidence({api,id}:{api:ApiClient;id:string}){
 const query=useQuery({queryKey:['capture',id],queryFn:({signal})=>api.capture(id,signal)});
 return query.isPending?<p>Loading saved capture…</p>:query.error?<p role="alert">{query.error.message}</p>:query.data.manifest?<section aria-label="Saved visual evidence"><p><small>{query.data.manifest.rendererVersion} · Chromium {query.data.manifest.browserVersion}</small></p><p>Render warnings: {query.data.manifest.warnings.join(', ')||'none reported'}</p><div className="evidence-grid">{query.data.manifest.views.map(view=><figure key={view.name}><EvidenceImage api={api} id={id} view={view.name}/><figcaption>{view.name}<small className="identity"> SHA-256 {view.sha256}</small></figcaption></figure>)}</div></section>:<p>Capture {query.data.status}: {query.data.errorCode??'no published evidence'}</p>;
}

function Decision({api,draft,asset,annotation,onResolved,onDirty,fetching,onRefresh}:{api:ApiClient;draft:Suggestion;asset:Asset;annotation:Annotation;onResolved:(status:string)=>void;onDirty:(dirty:boolean)=>void;fetching:boolean;onRefresh:()=>Promise<void>}){
 const initialTags=[...new Map([...annotation.tags,...draft.tags].map(tag=>[tag.toLowerCase(),tag])).values()].join(', ');
 const initialDescription=[...new Set([annotation.description,draft.description].filter(Boolean))].join('\n\n');
 const [baseline,setBaseline]=useState({tags:initialTags,description:initialDescription});
 const [tags,setTags]=useState(initialTags),[description,setDescription]=useState(initialDescription);
 const [refreshing,setRefreshing]=useState(false);
 const dirty=tags!==baseline.tags||description!==baseline.description;
 useEffect(()=>{onDirty(dirty);},[dirty,onDirty]);
 useEffect(()=>()=>onDirty(false),[onDirty]);
 useEffect(()=>{
  // An untouched form follows fresh annotation/suggestion data; an edited form keeps the person's text.
  if(!dirty&&(tags!==initialTags||description!==initialDescription||baseline.tags!==initialTags||baseline.description!==initialDescription)){
   setTags(initialTags);setDescription(initialDescription);setBaseline({tags:initialTags,description:initialDescription});
  }
 },[dirty,tags,description,baseline,initialTags,initialDescription]);
 const intent=useRef<{value:string;key:string}|undefined>(undefined);const cache=useQueryClient();
 const mutation=useMutation({mutationFn:(decision:'accept'|'reject')=>{const payload={decision,assetRevision:asset.revision,expectedAnnotationVersion:annotation.version,...(decision==='accept'?{tags:tags.trim()?tags.split(','):[],description}:{})};const value=JSON.stringify(payload);if(intent.current?.value!==value)intent.current={value,key:crypto.randomUUID()};return api.review(draft.id,payload,intent.current.key);},onSuccess:result=>{onDirty(false);onResolved(result.status);for(const queryKey of [['suggestions'],['annotations',asset.id],['asset',asset.id],['assets'],['history',asset.id]])void cache.invalidateQueries({queryKey});}});
 const annotationChanged=draft.expectedAnnotationVersion!==annotation.version;
 const revisionChanged=draft.assetRevision!==asset.revision;
 const blocked=draft.stale||draft.conflict||revisionChanged||annotationChanged;
 async function refreshReview(){
  if(dirty&&!confirm('Refresh this review? Unsaved final edits will be discarded.'))return;
  setRefreshing(true);
  try{await onRefresh();}finally{setRefreshing(false);}
 }
 return <><h3>Current reviewed tags</h3><div className="tag-list">{annotation.tags.map(tag=><span className="tag" key={tag}>{tag}</span>)}</div><p>{annotation.description||'No reviewed description.'}</p>{draft.status==='pending'?<><h3>Review final replacement</h3>{blocked&&<p role="alert">Current content or human annotations changed. Acceptance is blocked; refresh and request a new current draft.</p>}{blocked&&(annotationChanged||revisionChanged)&&<p>A newer {annotationChanged&&revisionChanged?'annotation version and asset revision are':annotationChanged?'annotation version is':'asset revision is'} current; your edits are kept, but acceptance stays blocked until you refresh with a new draft.</p>}<ReviewControls tags={tags} description={description} setTags={setTags} setDescription={setDescription} blocked={blocked} pending={mutation.isPending} fetching={fetching} onAccept={()=>mutation.mutate('accept')} onReject={()=>mutation.mutate('reject')}/>{mutation.error&&<p role="alert">{mutation.error.message} Final edits are retained.</p>}<Button variant="outline" disabled={refreshing||mutation.isPending} onClick={()=>{void refreshReview();}}>Refresh review</Button></>:<p>Review outcome: {draft.status}</p>}</>;
}

function Detail({api,draft,onResolved,onDirty}:{api:ApiClient;draft:Suggestion;onResolved:(status:string)=>void;onDirty:(dirty:boolean)=>void}){
 const cache=useQueryClient();
 const asset=useQuery({queryKey:['asset',draft.assetId],queryFn:({signal})=>api.asset(draft.assetId,signal),refetchOnMount:'always'});
 const annotation=useQuery({queryKey:['annotations',draft.assetId],queryFn:({signal})=>api.annotations(draft.assetId,signal),refetchOnMount:'always'});
 // Wait for fresh values the first time this suggestion is opened, then keep Decision mounted
 // through background refetches so unsaved form state survives; only its actions disable while fetching.
 const [initialFresh,setInitialFresh]=useState(false);
 const [formVersion,setFormVersion]=useState(0);
 useEffect(()=>{
  if(!initialFresh&&asset.isFetchedAfterMount&&annotation.isFetchedAfterMount&&!asset.isFetching&&!annotation.isFetching&&asset.isSuccess&&annotation.isSuccess)setInitialFresh(true);
 },[initialFresh,asset.isFetchedAfterMount,annotation.isFetchedAfterMount,asset.isFetching,annotation.isFetching,asset.isSuccess,annotation.isSuccess]);
 async function reloadReview(){
  await Promise.all([
   cache.invalidateQueries({queryKey:['suggestions']}),
   cache.invalidateQueries({queryKey:['asset',draft.assetId]}),
   cache.invalidateQueries({queryKey:['annotations',draft.assetId]}),
  ]);
  setFormVersion(value=>value+1);
 }
 const readyAsset=initialFresh?asset.data:undefined;
 const readyAnnotation=initialFresh?annotation.data:undefined;
 const fetching=asset.isFetching||annotation.isFetching;
 return <><h2>{asset.data?.name??draft.assetId}</h2><p className="identity">Evidence revision {draft.assetRevision}</p><h3>Suggested metadata</h3><p>{draft.model}</p><p>Agent {draft.agent}</p><p>Self-reported confidence (unverified)</p><p>{draft.confidence===null?'Not supplied':draft.confidence}</p><div className="tag-list">{draft.tags.map(tag=><span className="tag" key={tag}>{tag}</span>)}</div><p>{draft.description}</p>{draft.captureIds.map(id=><CaptureEvidence key={id} api={api} id={id}/>)}{asset.error||annotation.error?<p role="alert">Current catalog values unavailable.</p>:null}{readyAsset&&readyAnnotation?<Decision key={draft.id+':'+formVersion} api={api} draft={draft} asset={readyAsset} annotation={readyAnnotation} onResolved={onResolved} onDirty={onDirty} fetching={fetching} onRefresh={reloadReview}/>:!asset.error&&!annotation.error?<p>Loading current catalog annotation…</p>:null}</>;
}

export function ReviewPage({api,onDirty}:{api:ApiClient;onDirty:(dirty:boolean)=>void}){
 const [status,setStatus]=useState('pending'),[page,setPage]=useState(1),[selected,setSelected]=useState(''),[message,setMessage]=useState(''),[dirty,setDirty]=useState(false);
 const filter=useRef<HTMLSelectElement>(null);
 useEffect(()=>onDirty(dirty),[dirty,onDirty]);
 const query=useQuery({queryKey:['suggestions',status,page],queryFn:({signal})=>api.suggestions(status,page,signal)});
 const current=query.data?.items.find(item=>item.id===selected)??query.data?.items[0];
 function discardCheck(){return !dirty||confirm('Discard unsaved review edits and continue?');}
 function changeFilter(value:string){if(!discardCheck())return;setDirty(false);setStatus(value);setPage(1);}
 function changePage(next:number){if(!discardCheck())return;setDirty(false);setPage(next);}
 return <main className="workspace"><div className="page-heading"><div><p className="eyebrow">HUMAN REVIEW</p><h1>AI suggestions</h1></div><p>Pending output is unpublished.</p></div>{message&&<p role="status">Suggestion {message}. Unity refresh: Apply provider settings.</p>}<div className="library-layout"><section className="panel"><label>Suggestion status<select ref={filter} value={status} onChange={event=>changeFilter(event.target.value)}><option value="pending">Pending</option><option value="accepted">Accepted</option><option value="rejected">Rejected</option></select></label>{query.isPending?<p>Loading suggestions…</p>:query.error?<p role="alert">{query.error.message}</p>:<><p>{query.data.totalItems} suggestions</p><ul className="asset-list">{query.data.items.map(item=><li key={item.id}><button className="asset-row" onClick={()=>{if(!discardCheck())return;setDirty(false);setSelected(item.id);}} aria-pressed={current?.id===item.id}><span>{item.tags.join(', ')||'Untitled suggestion'}<small>{item.status}{item.stale?' · stale':''}{item.conflict?' · newer human edit':''}</small></span></button></li>)}</ul><nav><Button variant="outline" disabled={page===1} onClick={()=>changePage(page-1)}>Previous suggestions</Button><span>Page {page}</span><Button variant="outline" disabled={page*50>=query.data.totalItems} onClick={()=>changePage(page+1)}>Next suggestions</Button></nav></>}</section><section className="panel">{current?<Detail key={current.id} api={api} draft={current} onResolved={result=>{setMessage(result);filter.current?.focus();}} onDirty={setDirty}/>:<p>No suggestions in this page.</p>}</section></div></main>;
}
