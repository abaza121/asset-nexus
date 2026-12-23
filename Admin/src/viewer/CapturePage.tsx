import { useEffect,useState } from 'react';import { z } from 'zod';import { AssetViewer } from './AssetViewer';
const schema=z.object({job:z.object({assetRevision:z.string(),status:z.literal('running')}),asset:z.object({id:z.uuid(),extension:z.string(),revision:z.string(),relativePath:z.string(),origin:z.enum(['upload','scan'])})});
export function CapturePage({jobId}:{jobId:string}){
 const [asset,setAsset]=useState<z.infer<typeof schema>['asset']>();const [error,setError]=useState('');
 useEffect(()=>{const abort=new AbortController();void (async()=>{try{const response=await fetch('/api/v1/worker/jobs/'+jobId,{signal:abort.signal});if(!response.ok)throw new Error('Capture assignment unavailable.');const result=schema.parse(await response.json());if(result.asset.revision!==result.job.assetRevision)throw new Error('Capture revision changed.');if(!abort.signal.aborted)setAsset(result.asset);}catch(error){if(!abort.signal.aborted)setError(error instanceof Error?error.message:'Capture failed.');}})();return()=>abort.abort();},[jobId]);
 return <main style={{width:1024,margin:0}}>{asset?<AssetViewer key={asset.id} assetId={asset.id} extension={asset.extension} relativePath={asset.relativePath} origin={asset.origin}/>:<p role="status">{error||'Loading assigned revision…'}</p>}</main>;
}
