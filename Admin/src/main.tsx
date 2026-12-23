import {createRoot} from 'react-dom/client';
import {useCallback,useEffect,useState} from 'react';
import {QueryClient,QueryClientProvider} from '@tanstack/react-query';
import {CapturePage} from './viewer/CapturePage';
import {LibraryPage} from './features/library/LibraryPage';
import {ApiClient} from './api/client';
import {Button} from './components/ui/button';
import {clearDrafts,hasDrafts} from './features/annotations/AnnotationEditor';
import {ReviewPage} from './features/review/ReviewPage';
import './styles.css';

const queryClient=new QueryClient({defaultOptions:{queries:{retry:false,refetchOnWindowFocus:false}}});

function AdminApp(){
 const [api,setApi]=useState<ApiClient>(),[token,setToken]=useState(''),[libraryDirty,setLibraryDirty]=useState(false),[reviewDirty,setReviewDirty]=useState(false),[bulkRunning,setBulkRunning]=useState(false),[view,setView]=useState(location.pathname.startsWith("/admin/review")?"review":"library");
 const dirty=libraryDirty||reviewDirty||hasDrafts();
 const markLibraryDirty=useCallback((value:boolean)=>setLibraryDirty(value||hasDrafts()),[]);
 const markReviewDirty=useCallback((value:boolean)=>setReviewDirty(value),[]);
 useEffect(()=>{if(!dirty&&!bulkRunning)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue="";};addEventListener("beforeunload",warn);return()=>removeEventListener("beforeunload",warn);},[dirty,bulkRunning]);
 function reset(){setBulkRunning(false);setApi(undefined);setToken('');queryClient.clear();}
 function signOut(){if(bulkRunning&&!confirm('A bulk action is still running. Sign out and stop the remaining work?'))return;if(dirty&&!confirm('Discard unsaved drafts and sign out?'))return;clearDrafts();setLibraryDirty(false);setReviewDirty(false);reset();}
 function showLibrary(){if(view==="library")return;if(reviewDirty&&!confirm('Discard unsaved review edits and return to the library?'))return;setView("library");history.replaceState(null,"","/admin/");}
 function showReview(){if(view==="review")return;if(bulkRunning&&!confirm('A bulk action is still running. Leave the library and stop the remaining work?'))return;if(dirty&&!confirm("Leave the editor? Your unsaved draft stays in memory."))return;setBulkRunning(false);setView("review");history.replaceState(null,"","/admin/review");}
 return api?<><header className="topbar"><span className="brand">Asset Nexus <small> / local administration</small></span><nav aria-label="Administration"><Button variant="ghost" onClick={showLibrary}>Library</Button><Button variant="ghost" onClick={showReview}>Review suggestions</Button><Button variant="outline" onClick={signOut}>Sign out</Button></nav></header>{view==="library"?<LibraryPage api={api} onDirty={markLibraryDirty} onBulkRunning={setBulkRunning}/>:<ReviewPage api={api} onDirty={markReviewDirty}/>}</>:<main className="login panel"><p className="eyebrow">LOCAL ADMINISTRATION</p><h1>Asset Nexus</h1><p>Connect with the admin token created by the local service operator.</p><form onSubmit={event=>{event.preventDefault();const entered=token.trim();if(entered){setApi(new ApiClient(entered,reset));setToken('');}}}><label htmlFor="admin-token">Admin token</label><input id="admin-token" type="password" autoComplete="off" value={token} onChange={event=>setToken(event.target.value)} required/><Button type="submit">Connect</Button></form><p><small>The token stays in memory and clears on reload or sign-out.</small></p></main>;
}
const element=document.getElementById('root');if(!element)throw new Error('Missing application root');const capture=location.pathname.match(/^\/capture\/([-a-f0-9]{36})$/);
createRoot(element).render(<QueryClientProvider client={queryClient}>{capture?<CapturePage jobId={capture[1]}/>:<AdminApp/>}</QueryClientProvider>);
