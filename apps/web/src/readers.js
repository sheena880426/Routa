const mediaTypes={mp4:'video/mp4',mov:'video/quicktime',mp3:'audio/mpeg',wav:'audio/wav'};
function mediaInfo(file,ext){
  return new Promise((resolve,reject)=>{
    const el=document.createElement(mediaTypes[ext].startsWith('video')?'video':'audio');
    const url=URL.createObjectURL(file.slice(0,file.size,mediaTypes[ext]));
    const finish=()=>{
      const seconds=el.duration;
      clearTimeout(timer);el.onloadedmetadata=el.onerror=null;el.removeAttribute('src');el.load();URL.revokeObjectURL(url);
      if(!Number.isFinite(seconds)||seconds<=0)return reject(Error('無法取得影音長度'));
      const size=file.size<1048576?(file.size/1024).toFixed(1)+' KiB':(file.size/1048576).toFixed(2)+' MiB';
      resolve('影音 · '+size+' · '+Math.floor(seconds/60)+' 分 '+(seconds%60).toFixed(1)+' 秒');
    };
    const timer=setTimeout(finish,12000);
    el.preload='metadata';el.onloadedmetadata=el.onerror=finish;el.src=url;
  });
}
const imageFormats=new Set(['png','jpg','jpeg','webp','bmp']);
const extraFormats=new Set(['docx','xlsx','xls',...imageFormats]);
let readerAssets,ocrEngine,ocrScript,ocrTimer,activeImage;
function asset(name){
  readerAssets??=JSON.parse(document.getElementById('reader-assets').textContent);
  return Uint8Array.from(atob(readerAssets[name]),ch=>ch.charCodeAt(0));
}
function jsURL(...parts){
  return URL.createObjectURL(new Blob(parts,{type:'text/javascript'}));
}
function readOffice(bytes,ext){
  return new Promise((resolve,reject)=>{
    const url=jsURL(asset(ext==='docx'?'word':'excel'),'\n;\n',asset('office'));
    const w=new Worker(url);
    const finish=result=>{
      clearTimeout(timeout);w.terminate();URL.revokeObjectURL(url);
      result.error?reject(Error(result.error)):resolve(result);
    };
    const timeout=setTimeout(()=>finish({error:'文件解析逾時'}),30000);
    w.onerror=()=>finish({error:'文件解析失敗'});
    w.onmessage=e=>finish(e.data);
    w.postMessage({bytes,ext},[bytes]);
  });
}
function loadOCR(){
  if(window.Tesseract)return Promise.resolve();
  return new Promise((ok,fail)=>{
    const script=document.createElement('script');
    const url=jsURL(asset('ocr'));
    script.onload=()=>{URL.revokeObjectURL(url);ok()};
    script.onerror=()=>{URL.revokeObjectURL(url);fail(Error('OCR 載入失敗'))};
    script.src=url;document.head.append(script);
  });
}
function releaseOCR(){
  clearTimeout(ocrTimer);
  ocrEngine?.terminate();ocrEngine=null;
  if(ocrScript)URL.revokeObjectURL(ocrScript);
  ocrScript=null;
}
async function recognizeFile(file){
  clearTimeout(ocrTimer);
  const bitmap=await createImageBitmap(file);
  if(bitmap.width*bitmap.height>24000000){bitmap.close();throw Error('圖片超過 2,400 萬畫素')}
  const canvas=document.createElement('canvas');
  const scale=Math.min(1,3200/Math.max(bitmap.width,bitmap.height));
  canvas.width=Math.max(1,Math.round(bitmap.width*scale));canvas.height=Math.max(1,Math.round(bitmap.height*scale));
  const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);bitmap.close();
  activeImage=displayName(file.name);
  let timeout;
  try {
    const run=async()=>{
      if(!ocrEngine){
        await loadOCR();
        // Initialize with language identifiers after loading the embedded binary language data.
        const initBridge="self.addEventListener('message',e=>{if(e.data.action==='initialize')e.data.payload.langs=['chi_tra','eng']});";
        ocrScript=jsURL(initBridge,asset('core'),'\n;\n',asset('worker'));
        const languages=['chi_tra','eng'].map(code=>({code,data:asset(code)}));
        const script=ocrScript;
        const engine=await Tesseract.createWorker(languages,1,{workerPath:script,workerBlobURL:false,cacheMethod:'none',gzip:true,
          logger:m=>{if(activeImage && m.status==='recognizing text') localMeter.active('圖片辨識 · '+activeImage+' · '+Math.round(m.progress*100)+'%')},
          errorHandler:()=>{}});
        if(script!==ocrScript){engine.terminate();throw Error('OCR 已取消')}
        ocrEngine=engine;
      }
      const {data}=await ocrEngine.recognize(canvas);
      return {text:data.text.replace(/(?<=\p{Script=Han})[ \t]+(?=\p{Script=Han})/gu,''),method:'圖片 OCR · '+Math.round(data.confidence)+' 分'};
    };
    return await Promise.race([run(),new Promise((_,fail)=>{timeout=setTimeout(()=>fail(Error('OCR 逾時')),90000)})]);
  }catch(e){releaseOCR();throw e}
  finally{clearTimeout(timeout);activeImage=null;ocrTimer=setTimeout(releaseOCR,45000)}
}
function showExtract(f){
  const dlg=document.getElementById('extract-dialog');
  dlg.querySelector('h2').textContent=displayName(f.name);
  dlg.querySelector('p').textContent=[f.method||readStatus[f.status],f.size+' bytes',displayName(f.name)!==f.name?'原檔名 '+f.name:''].filter(Boolean).join(' ｜ ');
  dlg.querySelector('pre').textContent=f.media?'只讀取影音基本資訊。':(f.riskCache??scanRisk(f)).some(a=>a.where==='內文'&&a.paired)?'偵測到成組的敏感資料，已隱藏內文。請在原始檔案中核對。':maskPreview(f.preview||f.content||'尚無可預覽的內文');
  dlg.showModal();dlg.querySelector('pre').scrollTop=0;
}
const extractDialog=document.getElementById('extract-dialog');
extractDialog.querySelector('button').onclick=()=>extractDialog.close();
extractDialog.onclose=()=>{extractDialog.querySelector('pre').textContent=''};
