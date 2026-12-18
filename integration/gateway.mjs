import {createServer,request} from 'node:http';
import {readFileSync} from 'node:fs';
import {timingSafeEqual} from 'node:crypto';

const host='127.0.0.1:8790';
const read=k=>readFileSync('/run/secrets/'+k,'utf8').trim();
const token=read('token');
const submitter='test-alice', reviewer='test-reviewer';
const users=[submitter,reviewer].map(user=>[user,Buffer.from(user+':'+read(user))]);
const page=readFileSync('/app/index.html');
const routes=new Map([
  ['POST /api/analyze',[submitter,'analyze','secure-web',420]],
  ['POST /api/cancel-analysis',[submitter,'cancel-analysis','secure-web',30]],
  ['POST /review-desk/preview',[reviewer,'review-preview','routa-review-desk',30]],
  ['POST /api/review',[submitter,'review','secure-web',30]],
  ['GET /review-desk',[reviewer,'review-desk',null,30]],
  ['POST /review-desk/decision',[reviewer,'review-decision','routa-review-desk',300]]
]);
function authenticate(value=''){
  if(!value.startsWith('Basic '))return;
  const given=Buffer.from(value.slice(6),'base64');
  return users.find(([,expected])=>given.length===expected.length&&timingSafeEqual(given,expected))?.[0];
}

// Use a fresh allowlist. Neither browser credentials nor supplied identity headers pass through.
function forward([user,path,client,seconds],type,body){
  const headers={'X-Routa-User':user,'X-Routa-Gateway-Token':token};
  if(client)Object.assign(headers,{'X-Routa-Client':client,'Content-Type':type,'Content-Length':body.length});
  return new Promise((resolve,reject)=>{
    const req=request({hostname:'n8n',port:5678,path:'/webhook/routa/'+path,method:client?'POST':'GET',
      headers,signal:AbortSignal.timeout(seconds*1000)},res=>{
      const parts=[];
      res.on('error',reject).on('data',b=>parts.push(b)).on('end',()=>{
        let data;
        try{data=JSON.parse(Buffer.concat(parts).toString());}catch{}
        resolve({status:res.statusCode,data});
      });
    });
    req.on('error',reject).end(body);
  });
}

createServer(async(req,res)=>{
  res.setHeader('Cache-Control','no-store');
  res.setHeader('X-Content-Type-Options','nosniff');
  res.setHeader('X-Frame-Options','DENY');
  res.setHeader('Referrer-Policy','no-referrer');
  const json=(status,data)=>res.writeHead(status,{'Content-Type':'application/json; charset=utf-8'}).end(JSON.stringify(data));
  const error=(status,code)=>json(status,{code,retryable:status===503});
  const html=value=>res.writeHead(200,{'Content-Type':'text/html; charset=utf-8'}).end(value);
  const h=req.headers;
  if(h.host!==host || (h.origin && h.origin!=='http://'+host) ||
    (h['sec-fetch-site'] && !['none','same-origin'].includes(h['sec-fetch-site'])))return error(403,'FORBIDDEN');
  const home=req.method==='GET' && ['/','/secure/index.html'].includes(req.url);
  const route=routes.get(req.method+' '+req.url);
  if(!home&&!route)return error(404,'FILE_NOT_FOUND');
  const user=authenticate(h.authorization);
  if(!user){
    res.setHeader('WWW-Authenticate','Basic realm="Routa classroom"');
    return error(401,'UNAUTHENTICATED');
  }
  if(user!==(home?submitter:route[0]))return error(403,'FORBIDDEN');
  if(home)return html(page);
  const [,path,client]=route;
  const type=h['content-type']||'';
  try{
    const chunks=[];
    if(client){
      if(h.origin!=='http://'+host||h['x-routa-client']!==client)return error(403,'FORBIDDEN');
      if(!(path==='analyze'?/^multipart\/form-data;\s*boundary=/i:/^application\/json(?:;|$)/i).test(type))
        return error(400,'INVALID_REQUEST');
      let size=0;
      const limit=path==='analyze'?11*1024*1024:16384;
      if(Number(h['content-length'])>limit)return error(413,'FILE_TOO_LARGE');
      for await(const chunk of req){
        size+=chunk.length;
        if(size>limit)return error(413,'FILE_TOO_LARGE');
        chunks.push(chunk);
      }
    }
    const {status,data}=await forward(route,type,Buffer.concat(chunks));
    if(status===200 && path==='review-desk' && typeof data?.html==='string'){
      res.setHeader('Content-Security-Policy',"default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
      return html(data.html);
    }
    if(status===200 && data?.fileId && path!=='review-desk')return json(200,data);
    if(status===413)return error(413,'FILE_TOO_LARGE');
    if(status===403)return error(403,'FORBIDDEN');
    if(status>=400&&/^[A-Z_]+$/.test(data?.code)&&typeof data?.retryable==='boolean')
      return json(status,{code:data.code,retryable:data.retryable});
    return error(503,'SERVICE_UNAVAILABLE');
  }catch{return error(503,'SERVICE_UNAVAILABLE');}
}).listen(8787,'0.0.0.0');
