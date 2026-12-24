// Bounded, strict CSV parser with quoted fields, escaped quotes and CRLF support.
export function parseTable(text:string,headers:readonly string[],maxRows:number):Record<string,string>[] {
  if(!text||text.length>25000)throw new Error('CSV must be 1–25,000 characters.');
  const rows:string[][]=[];let row:string[]=[],cell='',quoted=false,closed=false;
  const push=()=>{row.push(cell.trim());cell='';closed=false;};
  const line=()=>{push();if(row.some(Boolean))rows.push(row);row=[];if(rows.length>maxRows+1)throw new Error('Too many CSV rows.');};
  for(let i=0;i<text.length;i++){
    const ch=text[i];
    if(quoted){
      if(ch==='"'){if(text[i+1]==='"'){cell+='"';i++;}else{quoted=false;closed=true;}}
      else cell+=ch;
    }else if(ch===',')push();
    else if(ch==='\n'||ch==='\r'){if(ch==='\r'&&text[i+1]==='\n')i++;line();}
    else if(ch==='"'&&!cell&&!closed)quoted=true;
    else if(closed||ch==='"')throw new Error('Invalid CSV quoting.');
    else cell+=ch;
  }
  if(quoted)throw new Error('Unclosed CSV quote.');
  line();
  if(rows.shift()?.join(',')!==headers.join(',')||!rows.length||rows.some(r=>r.length!==headers.length))throw new Error('CSV requires header '+headers.join(',')+' and correctly sized rows.');
  return rows.map(r=>Object.fromEntries(headers.map((h,i)=>[h,r[i]])));
}
// Excel/LibreOffice formula injection defense. Quote every cell and escape double quotes.
export function csvCell(value:string){
  const escaped=/^\s*[=+\-@]|^[\t\r\n]/.test(value)?"'"+value:value;
  return '"'+escaped.replaceAll('"','""')+'"';
}
export function exportTable(filename:string,headers:readonly string[],rows:Record<string,string>[]){
  const text=[headers.map(csvCell).join(','),...rows.map(r=>headers.map(h=>csvCell(r[h]??'')).join(','))].join('\r\n');
  const url=URL.createObjectURL(new Blob([text],{type:'text/csv;charset=utf-8'}));
  const link=document.createElement('a');link.href=url;link.download=filename;link.click();setTimeout(()=>URL.revokeObjectURL(url),1000);
}
