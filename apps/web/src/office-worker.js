// This worker receives only one document and exits after extraction.
self.onmessage = async ({data:{bytes,ext}}) => {
  try {
    const data = new Uint8Array(bytes);
    if (ext==='docx' || ext==='xlsx') {
      if (data[0]!==80 || data[1]!==75) throw Error('invalid');
      const view=new DataView(bytes);
      let end=data.length-22;
      while(end>=0 && end>=data.length-65557 && view.getUint32(end,true)!==0x06054b50) end--;
      if(end<0 || end<data.length-65557) throw Error('invalid');
      const count=view.getUint16(end+10,true);
      let offset=view.getUint32(end+16,true), total=0;
      if(count>5000) throw Error('limit');
      for(let i=0;i<count;i++){
        if(view.getUint32(offset,true)!==0x02014b50) throw Error('invalid');
        total+=view.getUint32(offset+24,true);
        if(total>64000000) throw Error('limit');
        offset+=46+view.getUint16(offset+28,true)+view.getUint16(offset+30,true)+view.getUint16(offset+32,true);
      }
    } else if (data[0]!==208 || data[1]!==207) throw Error('invalid');
    if(ext==='docx'){
      const result=await mammoth.extractRawText({arrayBuffer:bytes},{externalFileAccess:false});
      if(result.value.length>2000000) throw Error('limit');
      self.postMessage({text:result.value,method:'Word · DOCX'});
      return;
    }
    const book=XLSX.read(data,{type:'array',cellHTML:false,cellFormula:false,bookVBA:false});
    const blocks=[],contents=[];
    let size=0,count=0;
    for (const name of book.SheetNames){
      const sheet=book.Sheets[name],rows=new Map();
      for(const key of Object.keys(sheet)){
        if(!/^[A-Z]+[0-9]+$/.test(key)) continue;
        if(++count>150000) throw Error('limit');
        const text=XLSX.utils.format_cell(sheet[key]).trim();
        if(!text) continue;
        if((size+=text.length)>2000000) throw Error('limit');
        const {r,c}=XLSX.utils.decode_cell(key);
        if(!rows.has(r)) rows.set(r,[]);
        rows.get(r).push([c,text]);
      }
      const columns=[...new Set([...rows.values()].flatMap(row=>row.map(([col])=>col)))].sort((a,b)=>a-b);
      if(columns.length*rows.size>1000000)throw Error('limit');
      contents.push('【工作表】');
      const lines=[...rows].sort((a,b)=>a[0]-b[0]).map(([r,cells])=>{
        const values=new Map(cells);
        const line=columns.map(col=>values.get(col)||'').join('  ｜  ');
        contents.push(line);
        return (r+1)+'    '+line;
      });
      blocks.push('【'+name+'】\n'+(lines.join('\n')||'（空白）'));
    }
    self.postMessage({text:contents.join('\n'),preview:blocks.join('\n\n'),method:'Excel · '+blocks.length+' 張工作表'});
  } catch(e){self.postMessage({error:e.message==='limit'?'超過安全讀取上限':'無法讀取，請確認格式、密碼或檔案完整性'})}
};
