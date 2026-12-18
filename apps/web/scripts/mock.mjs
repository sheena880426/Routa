// Test only. Volatile single-user fixture service, never a production authentication layer.
import {createHash,randomUUID} from 'node:crypto';
export function createMock(){
  const calls=[], results=new Map(), pending=new Set(), cancelled=new Set(), overrides=[];
  const fail=(send,status,code)=>send(status,{code,retryable:status===503||code==='IN_PROGRESS'});
  async function handle(req,send){
    const type=req.headers.get('content-type')||'';
    const cancel=req.url.endsWith('/cancel-analysis');
    if(cancel||req.url.endsWith('/review')){
      if(type!=='application/json') return fail(send,400,'INVALID_REQUEST');
      const data=await req.json();
      if(Object.keys(data).join()!=='fileId'||!data.fileId) return fail(send,400,'INVALID_REQUEST');
      calls.push(data);
      if(overrides.length) return overrides.shift()(send,data);
      if(![...results.values()].some(x=>x.answer.fileId===data.fileId)) return fail(send,404,'FILE_NOT_FOUND');
      if(cancel){
        if(pending.has(data.fileId))return fail(send,409,'CASE_CLOSED');
        cancelled.add(data.fileId);
        return send(200,{...data,status:'cancelled',cleaned:true});
      }
      if(cancelled.has(data.fileId))return fail(send,410,'FILE_EXPIRED');
      pending.add(data.fileId);
      return send(200,{...data,status:'pending_review'});
    }
    if(!type.startsWith('multipart/form-data; boundary=')) return fail(send,400,'INVALID_REQUEST');
    const form=await req.formData();
    const {file,protectionRequired,requestId,webCategory}=Object.fromEntries(form);
    if([...form.keys()].sort().join()!=='file,protectionRequired,requestId,webCategory'||!(file instanceof File)||!requestId||!['true','false'].includes(protectionRequired)||!['PENDING','CONTRACT','INVOICE','HR','MEETING','POLICY','PROCEDURE','SPEC','RECORD','CODE','PHOTO','OTHER'].includes(webCategory)) return fail(send,400,'INVALID_REQUEST');
    const digest=createHash('sha256').update(new Uint8Array(await file.arrayBuffer())).digest('hex');
    const key=JSON.stringify([digest,file.name,webCategory,protectionRequired]);
    const call={requestId,webCategory,name:file.name,digest};
    calls.push(call);
    if(overrides.length) return overrides.shift()(send,call);
    if(file.size>10485760) return fail(send,413,'FILE_TOO_LARGE');
    if(!/\.(txt|docx|xlsx|xls|png|jpe?g|webp|bmp)$/i.test(file.name)) return fail(send,415,'UNSUPPORTED_TYPE');
    const prior=results.get(requestId);
    if(prior&&cancelled.has(prior.answer.fileId))return fail(send,410,'FILE_EXPIRED');
    if(prior) return prior.key===key ? send(200,prior.answer) : fail(send,409,'REQUEST_CONFLICT');
    const sample=file.name+' '+webCategory+' '+(/\.txt$/i.test(file.name)?await file.text():'');
    const category=webCategory!=='PENDING'?(['CONTRACT','INVOICE','MEETING'].includes(webCategory)?webCategory:'OTHER'):/合約|未命名01|契約/.test(sample)?'CONTRACT':/發票|收據/.test(sample)?'INVOICE':/會議/.test(sample)?'MEETING':'OTHER';
    const answer={requestId,fileId:randomUUID(),category,needEncrypt:true,
      sensitivity:/薪資/.test(sample)?'機密':['POLICY','PROCEDURE','RECORD','PHOTO'].includes(webCategory)?'內部':category==='OTHER'&&['PENDING','OTHER'].includes(webCategory)?'未知':'機密',
      reason:/薪資/.test(sample)?'模擬：會議內容涉及薪資，需保護':'模擬：依 Web 代碼或測試內容回覆，非正式 AI 結果'};
    results.set(requestId,{key,answer});
    return send(200,answer);
  }
  return {calls,results,pending,overrides,handle};
}
