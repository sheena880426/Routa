import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { spawn } from 'node:child_process';

export async function start({demo=false,port=8787}={}) {
  const mock = demo ? (await import('./mock.mjs')).createMock() : null;
  let html = await readFile(new URL('../secure/index.html',import.meta.url),'utf8');
  if(demo)html=html.replace('Secure · 本機送審','模擬示範 · 非真實 AI');
  else html=html.replace('Secure · 本機送審','串接預覽 · 尚未連接 n8n');
  const server=createServer(async(req,res)=>{
    const host='127.0.0.1:'+server.address().port;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('X-Frame-Options','DENY');
    const send=(status,data)=>res.writeHead(status,{'Content-Type':'application/json;charset=utf-8'}).end(JSON.stringify(data));
    if(req.headers.host!==host) return send(403,{code:'FORBIDDEN',retryable:false});
    if(process.env.ROUTA_TEST_LITE_HTTP==='1' && req.method==='GET' && req.url==='/lite')
      return res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(await readFile(new URL('../public/index.html',import.meta.url)));
    if(req.method==='GET' && req.url==='/health') return send(200,{ok:true});
    if(req.method==='GET' && req.url==='/') return res.writeHead(200,{'Content-Type':'text/html;charset=utf-8'}).end(html);
    if(req.method!=='POST'|| !['/api/analyze','/api/review','/api/cancel-analysis'].includes(req.url)) return send(404,{code:'FILE_NOT_FOUND',retryable:false});
    if(req.headers.origin!=='http://'+host || req.headers['x-routa-client']!=='secure-web') return send(403,{code:'FORBIDDEN',retryable:false});
    if(!mock) return send(503,{code:'SERVICE_UNAVAILABLE',retryable:true});
    try {
      const parts=[]; let size=0;
      for await (const chunk of req) {
        size+=chunk.length;
        if(size>11*1024*1024) return send(413,{code:'FILE_TOO_LARGE',retryable:false});
        parts.push(chunk);
      }
      const r=new Request('http://'+host+req.url,{method:'POST',headers:req.headers,body:Buffer.concat(parts)});
      return await mock.handle(r,send);
    } catch {return send(400,{code:'INVALID_REQUEST',retryable:false});}
  });
  await new Promise((ok,fail)=>server.once('error',fail).listen(port,process.env.ROUTA_CONTAINER==='1' && demo?'0.0.0.0':'127.0.0.1',ok));
  return {server,mock,url:'http://127.0.0.1:'+server.address().port+'/'};
}
if (process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href) {
  const demo=process.argv.includes('--demo');
  const {url}=await start({demo,port:demo?8788:8787});
  console.log(demo?'SIMULATION ONLY':'Local preview, no backend',url,'  Ctrl+C to stop');
  if(process.platform==='win32' && process.argv.includes('--open')) spawn('explorer.exe',[url]);
}
