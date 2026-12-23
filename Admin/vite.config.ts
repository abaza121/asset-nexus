import { defineConfig, type ProxyOptions } from 'vite';
const target='http://127.0.0.1:8787';
const proxy=Object.fromEntries(['/api','/files','/previews','/capture'].map(prefix=>[prefix,{target,changeOrigin:true,configure(server){server.on('proxyReq',request=>{request.setHeader('Origin',target);});}} satisfies ProxyOptions]));
export default defineConfig({server:{host:'127.0.0.1',allowedHosts:['127.0.0.1'],proxy}});
