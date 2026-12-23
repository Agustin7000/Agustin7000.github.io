import { parseCutList } from "./cut-import.mjs?v=2";
const $=id=>document.getElementById(id);
const v=$("video"), n=$("clipName"), scrub=$("scrub");
let d=0, lo=0, hi=0, clips=[], next=1, editing=null, beforeEdit=null, srcURL="", playingRange=null;
let running=false,cancelled=false,activeAbort=null,results=[],sourceSerial=0, nudging=false;
let cues=[],cueButtons=[],activeCue=-1,srtSerial=0,sourceFile=null;
let readingCuts=false;
let frameWorker=null, frameTimes=null, frameCursor=null;
const minCut=0.10;
function stamp(s){const ms=Math.max(0,Math.round(s*1000));return String(Math.floor(ms/60000)).padStart(2,"0")+":"+String(Math.floor(ms/1000)%60).padStart(2,"0")+"."+String(ms%1000).padStart(3,"0")}
function parse(s){const raw=s.trim().replace(",",".");if(!/^(?:\d+:)?\d+(?:\.\d{1,3})?$/.test(raw))return NaN;const parts=raw.split(":");return parts.length===2?Number(parts[0])*60+Number(parts[1]):Number(parts[0]);}
const ms=s=>Math.round(s*1000)/1000;
const clamp=(x,a,b)=>Math.max(a,Math.min(x,b));
const names=["play","pinIn","pinOut","scrub","inTime","outTime","markIn","markOut","clipName","preview","addBtn"];
function tell(s=""){ $("editStatus").textContent=s; }
function valid(){return d>=minCut && hi-lo>=minCut-1e-8}
function pos(){
  if(frameCursor&&v.paused&&Math.abs(v.currentTime-frameCursor.seek)<0.000002)return frameCursor.time;
  return clamp(v.currentTime||0,0,d);
}
function updateCurrent(){const at=pos(); $("current").textContent=stamp(at);if(!nudging)scrub.value=String(at); syncCue(at); }
function nameFromCues(start,end){
  if(!cues.length||end<=start)return "";
  // [start,end): a subtitle starting at the out point belongs to the next cut.
  let first="",last="";
  for(const cue of cues){
    if(cue.a>=end-1e-8)break;
    if(cue.b<=start+1e-8)continue;
    const label=cue.text.replace(/\|/gu," / ").replace(/[\s\u0000-\u001f\u007f]+/gu," ").trim();
    if(!label)continue;
    if(!first)first=label;
    last=label;
  }
  const shorten=(s,max)=>{
    if(s.length<=max)return s;
    let prefix="";
    for(const char of s){
      if(prefix.length+char.length>=max)break;
      prefix+=char;
    }
    return prefix.trimEnd()+"…";
  };
  if(!first||first===last)return shorten(first,72);
  let left=Math.min(first.length,34),right=Math.min(last.length,34);
  left+=Math.min(68-left-right,first.length-left);
  right+=Math.min(68-left-right,last.length-right);
  return shorten(first,left)+" → "+shorten(last,right);
}
function suggestedName(){return nameFromCues(lo,hi)||"Corte "+next;}
function updateSuggestedName(){n.placeholder=suggestedName();}
function updateRange(keep=null){
  updateSuggestedName();
  if(keep!=="in")$("inTime").value=stamp(lo); if(keep!=="out")$("outTime").value=stamp(hi); $("length").textContent=stamp(hi-lo);
  $("selection").style.left=(d?100*lo/d:0)+"%";
  $("selection").style.width=(d?100*(hi-lo)/d:0)+"%";
  $("pinIn").style.left="clamp(0px, calc("+ (d?100*lo/d:0) +"% - 6px), calc(100% - 12px))";
  $("pinOut").style.left="clamp(0px, calc("+ (d?100*hi/d:0) +"% - 6px), calc(100% - 12px))";
  $("pinIn").setAttribute("aria-label","Arrastrar inicio, "+stamp(lo));
  $("pinOut").setAttribute("aria-label","Arrastrar fin, "+stamp(hi));
  $("preview").disabled=running||!valid(); $("addBtn").disabled=running||!valid();
  $("saveAsNew").disabled=running||!valid()||editing===null;
}
function lock(){
  for(const id of names)$(id).disabled=running||!d;
  $("file").disabled=running;$("demo").disabled=running;$("changeVideo").disabled=running;$("srtFile").disabled=running;
  $("importCuts").disabled=running||!d||readingCuts;
  $("exportCutsTxt").disabled=!clips.length;
  $("exportBtn").disabled=running||!clips.length||!d;
  $("cancel").hidden=!running;
  $("addBtn").textContent=editing===null?"Añadir a la cola":"Guardar cambios";
  $("editActions").hidden=editing===null;
  $("discardEdit").disabled=running||editing===null;
  updateRange();
}
function resetRange(full=false){
  editing=null;beforeEdit=null;n.value="";
  if(full){lo=0;hi=d;v.currentTime=0;}
  lock();
}
function currentRange(which,time,strict=false,partial=false,exact=false){
  if(!d)return;
  if(!Number.isFinite(time)||time<0||time>d+0.00051){if(!partial){tell("Ingresá un tiempo válido dentro del video."); updateRange();}return;}
  const x=clamp(exact?time:ms(time),0,d);
  if(which==="in"&&hi-x<minCut-1e-8){
    if(strict||d-x<minCut-1e-8){if(!partial){tell("El inicio debe quedar antes del fin.");updateRange();}return;}
    hi=d;
  }
  if(which==="out"&&x-lo<minCut-1e-8){
    if(strict||x<minCut-1e-8){if(!partial){tell("El fin debe quedar después del inicio.");updateRange();}return;}
    lo=0;
  }
  if(which==="in")lo=x;else hi=x;
  tell();updateRange(partial?which:null);
}
function indexFrames(file,token){
  function complete(times){
    if(token!==sourceSerial)return;
    frameWorker?.terminate();frameWorker=null;frameTimes=times;
    $("frameStatus").textContent=times?"← / →: un cuadro por vez.":"Este video no admite el paso cuadro a cuadro.";
  }
  $("frameStatus").textContent="Preparando el paso cuadro a cuadro…";
  try{
    frameWorker=new Worker(new URL("./frame-index.mjs?v=1",import.meta.url),{type:"module"});
    frameWorker.onmessage=e=>complete(e.data);
    frameWorker.onerror=()=>complete(null);
    frameWorker.postMessage({file,duration:d});
  }catch{complete(null);}
}
function adjacentFrame(time,direction){
  let a=0,b=frameTimes.length;
  // Find the next timestamp strictly on the requested side of the cursor.
  const limit=time+direction*.000002;
  while(a<b){
    const m=(a+b)>>1;
    if(direction>0?frameTimes[m]<=limit:frameTimes[m]<limit)a=m+1;
    else b=m;
  }
  return direction>0?a:a-1;
}
function stepFrame(direction,side=null){
  if(!frameTimes)return;
  const from=side==="in"?lo:side==="out"?hi:pos();
  // A marked boundary uses milliseconds; snap back to its own frame first.
  let time=from;
  if(side){
    const candidate=adjacentFrame(from-.000501,1);
    if(Math.abs((frameTimes[candidate]??Infinity)-from)<=.000501)time=frameTimes[candidate];
  }
  const index=adjacentFrame(time,direction);
  if(index<0||index>=frameTimes.length){v.pause();return;}
  const at=frameTimes[index];
  if(side){
    if(side==="in"?hi-at<minCut-1e-8:at-lo<minCut-1e-8)return;
    currentRange(side,at,true,false,true);
  }
  // Seek inside the frame, while I/O and the readout use its exact start.
  const next=frameTimes[index+1]??d;
  const seek=at+Math.min(.002,(next-at)/2);
  playingRange=null;v.pause();frameCursor={time:at,seek};
  v.currentTime=seek;updateCurrent();
}
function load(file){
  if(running)return;
  if(clips.length&&!window.confirm("¿Abrir otro video y vaciar la cola actual?"))return;
  const token=++sourceSerial;frameWorker?.terminate();frameWorker=null;frameTimes=null;frameCursor=null;$("frameStatus").textContent="";readingCuts=false;importStatus("Abrí el video antes de importar un TXT o MD.");sourceFile=file||null; $("changeVideo").hidden=true; v.pause(); playingRange=null; d=0;lo=hi=0;clips=[];next=1;clearResults();if(token>1)clearSrt();
  if(srcURL){URL.revokeObjectURL(srcURL);srcURL="";}
  const label=file?file.name:"Video de ejemplo";
  $("source").textContent="Cargando "+label+"…";$("dimensions").hidden=true; $("stage").setAttribute("aria-busy","true");
  v.hidden=true;$("emptyStage").hidden=false;
  $("duration").textContent=stamp(0);$("ticks").replaceChildren();updateCurrent();resetRange();draw();tell();
  v.onloadedmetadata=()=>{
    if(token!==sourceSerial)return;
    d=Number.isFinite(v.duration)?v.duration:0;
    if(d<minCut||!v.videoWidth){d=0;failed();return;}
    $("source").textContent=label;$("dimensions").textContent=v.videoWidth+" × "+v.videoHeight;$("dimensions").hidden=false;
    $("duration").textContent=stamp(d);scrub.max=String(d);
    for(let i=0;i<5;i++){const t=document.createElement("span");t.textContent=stamp(d*i/4).split(".")[0];$("ticks").append(t);}
    importStatus("Agregá cortes desde un TXT o MD.");
    v.hidden=false;$("emptyStage").hidden=true;$("changeVideo").hidden=false;$("stage").removeAttribute("aria-busy");resetRange(true);draw();updateCurrent();indexFrames(file,token);
  };
  function failed(){if(token!==sourceSerial)return;$("source").textContent="No se pudo abrir "+label;$("stage").removeAttribute("aria-busy");tell("Probá con un MP4 H.264 con audio AAC.");}
  v.onerror=failed;
  v.src=file?(srcURL=URL.createObjectURL(file)):"demo.mp4";v.load();
}
$("file").onchange=e=>{const f=e.target.files[0];e.target.value="";if(f)load(f)};
$("demo").onclick=()=>load();
$("changeVideo").onclick=()=>$("file").click();
for(const event of ["dragenter","dragover","dragleave","drop"]){
  $("stage").addEventListener(event,e=>{e.preventDefault();if(running)return;$("stage").classList.toggle("drag",event==="dragenter"||event==="dragover");if(event==="drop"&&e.dataTransfer.files[0])load(e.dataTransfer.files[0]);});
}
function seekUI(x){frameCursor=null;playingRange=null;v.pause();v.currentTime=clamp(x,0,d);updateCurrent();}
function bound(){return playingRange||{a:lo,b:hi};}
function endPlayback(end){frameCursor=null;v.pause();v.currentTime=end;playingRange=null;updateCurrent();}
scrub.addEventListener("input",()=>{
  if(!d||running)return;
  frameCursor=null;let x=clamp(Number(scrub.value),0,d);
  if(playingRange){const range=playingRange;if(x>=range.b){endPlayback(range.b);return;}x=Math.max(range.a,x);}
  else if(!v.paused&&x>=hi){endPlayback(hi);return;}
  v.currentTime=x;updateCurrent();
});
function toggle(){
  if(!d||running)return;
  if(!v.paused){v.pause();return;}
  frameCursor=null;const range=bound();
  if(pos()>=range.b-0.001||(playingRange&&pos()<range.a))v.currentTime=range.a;
  v.play().catch(()=>tell("No se pudo reproducir el video."));
}
$("play").onclick=toggle;
v.onclick=toggle;
for(const e of ["play","pause","ended"])v.addEventListener(e,()=>{$("play").textContent=v.paused?"▶ Reproducir":"Ⅱ Pausar";});
function enforceEnd(){if(!d||running||v.paused||v.seeking)return;const {b}=bound();if(pos()>=b)endPlayback(b);}
for(const e of ["timeupdate","seeked"])v.addEventListener(e,()=>{updateCurrent();enforceEnd();});
v.addEventListener("ended",()=>{if(!running&&playingRange)endPlayback(playingRange.b);});
function heartbeat(){
  if(d && !v.paused){updateCurrent();enforceEnd();}
  requestAnimationFrame(heartbeat);
}
requestAnimationFrame(heartbeat);
function startPreview(a,b){frameCursor=null;v.pause();v.currentTime=a;playingRange={a,b};v.play().catch(()=>{playingRange=null;tell("No se pudo previsualizar.");});}
$("preview").onclick=()=>{if(valid())startPreview(lo,hi)};
$("markIn").onclick=()=>currentRange("in",pos(),false,false,!!frameCursor);
$("markOut").onclick=()=>currentRange("out",pos(),false,false,!!frameCursor);
for(const [id,side] of [["inTime","in"],["outTime","out"]]){
  $(id).oninput=e=>currentRange(side,parse(e.target.value),true,true);
  $(id).onblur=e=>{if(e.target.value!==stamp(side==="in"?lo:hi))currentRange(side,parse(e.target.value),true);};
  $(id).onkeydown=e=>{if(e.key==="Enter"){e.preventDefault();e.target.blur();}};
}
for(const [id,side] of [["pinIn","in"],["pinOut","out"]]){
  const button=$(id);
  function drag(e){const r=scrub.parentElement.getBoundingClientRect();const x=clamp((e.clientX-r.left)/r.width,0,1)*d;
    const limited=side==="in"?clamp(x,0,Math.max(0,hi-minCut)):clamp(x,lo+minCut,d);
    currentRange(side,limited,true);seekUI(side==="in"?lo:hi);
  }
  button.onpointerdown=e=>{if(running||!d||e.button!==0)return;e.preventDefault();button.focus();button.setPointerCapture(e.pointerId);nudging=true;drag(e);};
  button.onpointermove=e=>{if(button.hasPointerCapture(e.pointerId))drag(e);};
  button.onlostpointercapture=()=>{nudging=false;updateCurrent();};
  button.onkeydown=e=>{
    if(!["ArrowLeft","ArrowRight"].includes(e.key)||running||e.ctrlKey||e.metaKey||e.altKey)return;
    e.preventDefault();
    const direction=e.key==="ArrowLeft"?-1:1;
    if(e.shiftKey){currentRange(side,clamp((side==="in"?lo:hi)+direction,0,d),true);seekUI(side==="in"?lo:hi);}
    else stepFrame(direction,side);
  };
}
document.addEventListener("keydown",e=>{
  if(!d||e.ctrlKey||e.metaKey||e.altKey||e.isComposing)return;
  const target=e.target instanceof Element?e.target:null;
  // Names and time fields keep their native text-editing behavior.
  if(target?.closest('textarea, input:not([type="range"]):not([type="file"]), [contenteditable]:not([contenteditable="false"]), [role="textbox"]'))return;
  if(e.code==="Space"||e.key===" "||e.key==="Spacebar"){
    e.preventDefault();e.stopPropagation();
    if(!running&&!e.repeat)toggle();
    return;
  }
  if(running)return;
  if(e.key==="ArrowLeft"||e.key==="ArrowRight"){
    if(target?.closest('[role="tab"], #pinIn, #pinOut'))return;
    e.preventDefault();
    stepFrame(e.key==="ArrowLeft"?-1:1);
    return;
  }
  const key=e.key.toLowerCase();
  if(key==="i"){e.preventDefault();currentRange("in",pos(),false,false,!!frameCursor);}
  else if(key==="o"){e.preventDefault();currentRange("out",pos(),false,false,!!frameCursor);}
},true);
function selectTab(open){
  for(const [t,p,isOpen] of [["queueTab","queuePanel",open==="queue"],["srtTab","srtPanel",open==="srt"]]){
    $(t).setAttribute("aria-selected",String(isOpen));$(t).tabIndex=isOpen?0:-1;$(p).hidden=!isOpen;
  }
}
for(const [name,other] of [["queue","srt"],["srt","queue"]]){
  const x=$(name+"Tab");x.onclick=()=>selectTab(name);
  x.onkeydown=e=>{const targets={ArrowLeft:other,ArrowRight:other,Home:"queue",End:"srt"};if(!targets[e.key])return;e.preventDefault();selectTab(targets[e.key]);$(targets[e.key]+"Tab").focus();};
}
function readSrt(raw){
  const normalized=raw.replace(/^\uFEFF/,"").replace(/\r\n?/g,"\n");
  const timing=/^\s*(\d{1,4}:[0-5]\d:[0-5]\d[,.]\d{1,3})\s*-->\s*(\d{1,4}:[0-5]\d:[0-5]\d[,.]\d{1,3})/;
  const clean=x=>x.replace(/<\/?(?:b|i|u|s|font)(?:\s+[^>]*)?>/gi,"").replace(/\{\\[^}]*\}/g,"");
  const sec=x=>{const [h,m,s]=x.replace(",",".").split(":").map(Number);return 3600*h+60*m+s;};
  const found=[];let entry=null;
  const flush=()=>{if(!entry)return;const text=clean(entry.lines.join("\n")).trim();if(text&&entry.b>entry.a)found.push({a:entry.a,b:entry.b,text});entry=null;};
  const rows=normalized.split("\n");
  for(let i=0;i<rows.length;i++){
    const line=rows[i], m=line.match(timing);
    if(m){flush();entry={a:sec(m[1]),b:sec(m[2]),lines:[]};}
    else if(entry&&!(/^\s*\d+\s*$/.test(line)&&timing.test(rows[i+1]||"")))entry.lines.push(line);
  }
  flush();return found.sort((a,b)=>a.a-b.a||a.b-b.b);
}
function syncCue(at){
  let from=0,to=cues.length-1,best=-1;
  while(from<=to){const m=(from+to)>>1;if(cues[m].a<=at+0.0005){best=m;from=m+1;}else to=m-1;}
  if(best>=0&&cues[best].b<=at)best=-1;
  if(best===activeCue)return;
  if(activeCue>=0)cueButtons[activeCue]?.removeAttribute("aria-current");
  activeCue=best;if(best>=0)cueButtons[best]?.setAttribute("aria-current","true");
}
function clearSrt(){++srtSerial;cues=[];cueButtons=[];activeCue=-1;updateSuggestedName();$("cues").replaceChildren();$("srtHelp").hidden=true;$("srtStatus").textContent="Elegí el .srt que corresponde al video.";}
function jumpCue(time){
  if(running)return;
  if(!d){$("srtStatus").textContent="Cargá el video para saltar a los subtítulos.";return;}
  if(time>d+0.001){$("srtStatus").textContent="Ese tiempo queda fuera del video.";return;}
  seekUI(time);
}
function drawCues(){
  const f=document.createDocumentFragment();cueButtons=[];activeCue=-1;
  for(const c of cues){
    const li=node("li");const jump=node("button","cue-main");jump.type="button";
    jump.append(node("span","cue-time",stamp(c.a)),node("span","cue-text",c.text));jump.onclick=()=>jumpCue(c.a);li.append(jump);
    btn(li,"Ir al final",()=>jumpCue(c.b)).setAttribute("aria-label","Ir al final del bloque "+stamp(c.a));
    cueButtons.push(jump);f.append(li);
  }
  $("cues").replaceChildren(f);$("srtHelp").hidden=!cues.length;syncCue(pos());
}
$("srtFile").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";if(!file||running)return;
  const token=++srtSerial;
  if(file.size>2_000_000){$("srtStatus").textContent="El SRT supera 2 MB; probá con un archivo más corto.";return;}
  try{
    const data=await file.arrayBuffer();if(token!==srtSerial)return;
    let raw;try{raw=new TextDecoder("utf-8",{fatal:true}).decode(data);}catch{raw=new TextDecoder("windows-1252").decode(data);}
    const found=readSrt(raw);
    if(!found.length||found.length>5000)throw Error("No se pudo leer el SRT o contiene más de 5.000 bloques.");
    cues=found;updateSuggestedName();drawCues();$("srtStatus").textContent=file.name+" · "+cues.length+(cues.length===1?" bloque":" bloques");
  }catch(err){if(token===srtSerial)$("srtStatus").textContent=err.message||"No se pudo leer el SRT.";}
};
const cutPrompt = `A partir del SRT o de la transcripción con tiempos del video que te adjunto, sugerime [cantidad] cortes distintos para Reels. Buscá ganchos fuertes y fragmentos que se entiendan solos. Usá los tiempos de ese archivo, nunca los inventes. Si no hay tiempos, pedime un SRT antes de crear la lista.

Entregame un archivo descargable llamado cortes.txt (UTF-8). Poné una línea por corte con este formato: MM:SS.mmm | MM:SS.mmm | Nombre breve. El primer tiempo es el inicio y el segundo es el fin. No uses tablas, numeración ni texto extra en el archivo. Usá nombres de hasta 72 caracteres y no incluyas | dentro de un nombre.`;
function importStatus(message,error=false){
  $("importStatus").textContent=message;
  $("importStatus").classList.toggle("import-error",error);
}
$("importHelp").onclick=()=>{
  const guide=$("importGuide"),open=guide.hidden;
  guide.hidden=!open;
  $("importHelp").setAttribute("aria-expanded",String(open));
  $("importHelp").textContent=open?"Ocultar instrucciones":"Mostrar instrucciones";
};
$("copyCutPrompt").onclick=async()=>{
  const fallback=$("cutPromptFallback");
  try{
    await navigator.clipboard.writeText(cutPrompt);
    fallback.hidden=true;$("copyCutStatus").textContent="Prompt copiado.";
  }catch{
    fallback.hidden=false;fallback.value=cutPrompt;fallback.focus();fallback.select();
    $("copyCutStatus").textContent="Copiá el texto seleccionado.";
  }
};
$("exportCutsTxt").onclick=()=>{
  if(!clips.length)return;
  const format=time=>{
    const value=stamp(time), split=value.indexOf(":"), minutes=Number(value.slice(0,split));
    return minutes<60?value:Math.floor(minutes/60)+":"+String(minutes%60).padStart(2,"0")+value.slice(split);
  };
  const rows=clips.map(({a,b,name})=>format(a)+" | "+format(b)+" | "+name);
  const url=URL.createObjectURL(new Blob([rows.join("\n")+"\n"],{type:"text/plain;charset=utf-8"}));
  const base=(sourceFile?.name?.replace(/\.[^.]+$/u,"")||"Video de ejemplo")
    .replace(/[<>:"/\\|?*\u0000-\u001f]/gu,"_").replace(/[. ]+$/u,"").trim()||"Video";
  const link=node("a");link.href=url;link.download=base+" (cortes).txt";
  document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),30000);
};
$("importCuts").onclick=()=>$("cutsFile").click();
$("cutsFile").onchange=async e=>{
  const file=e.target.files[0];e.target.value="";
  if(!file||running||!d||readingCuts)return;
  if(!/\.(txt|md)$/iu.test(file.name)||file.size>128_000){
    importStatus("Elegí un TXT o MD de hasta 128 KB.",true);return;
  }
  const token=sourceSerial;
  readingCuts=true;$("importCuts").disabled=true;
  try{
    const bytes=await file.arrayBuffer();
    if(token!==sourceSerial)return;
    if(running){importStatus("Esperá a que termine la exportación y volvé a importar.");return;}
    let raw;try{raw=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{raw=new TextDecoder("windows-1252").decode(bytes);}
    const {cuts,errors}=parseCutList(raw,d,minCut);
    if(errors.length){
      importStatus(["No se agregó ningún corte.",...errors.slice(0,5),...(errors.length>5?["Y "+(errors.length-5)+" líneas más para corregir."]:[])].join("\n"),true);
      return;
    }
    for(const cut of cuts)clips.push({...cut,id:next++});
    updateSuggestedName();
    clearResults();draw();
    importStatus(cuts.length===1?"1 corte agregado a la cola.":cuts.length+" cortes agregados a la cola.");
  }catch{
    if(token===sourceSerial)importStatus("No se pudo leer el archivo.",true);
  }finally{
    if(token===sourceSerial){readingCuts=false;$("importCuts").disabled=running||!d;}
  }
};
function node(tag,cls,text){const x=document.createElement(tag);if(cls)x.className=cls;if(text)x.textContent=text;return x;}
function btn(parent,label,action,disabled=false){const x=node("button","btn quiet",label);x.type="button";x.disabled=disabled;x.onclick=action;parent.append(x);return x;}

// ZIP "store": the clips are already compressed. Read small slices for CRC,
// and compose the final Blob from references to the original clips.
const zipCrcTable=Uint32Array.from({length:256},(_,n)=>{
  for(let i=0;i<8;i++)n=(n>>>1)^((n&1)?0xedb88320:0);
  return n>>>0;
});
async function makeClipZip(entries){
  const max=0xffffffff, chunk=4*1024*1024;
  if(entries.length>=0xffff)throw Error("Demasiados cortes para un ZIP.");
  const pieces=[],central=[],encoder=new TextEncoder();
  let offset=0,centralSize=0;
  for(const {blob,filename} of entries){
    const name=encoder.encode(filename);
    if(blob.size>=max||offset+30+name.length+blob.size>=max)throw Error("El ZIP supera el límite de 4 GB. Descargá los cortes por separado.");
    let crc=max;
    for(let p=0;p<blob.size;p+=chunk){
      for(const b of new Uint8Array(await blob.slice(p,p+chunk).arrayBuffer())){
        crc=(crc>>>8)^zipCrcTable[(crc^b)&255];
      }
    }
    crc=(crc^max)>>>0;
    const l=new DataView(new ArrayBuffer(30)),c=new DataView(new ArrayBuffer(46));
    l.setUint32(0,0x04034b50,true); l.setUint16(4,20,true); l.setUint16(6,0x0800,true);
    l.setUint16(12,0x21,true); l.setUint32(14,crc,true);
    l.setUint32(18,blob.size,true); l.setUint32(22,blob.size,true); l.setUint16(26,name.length,true);
    c.setUint32(0,0x02014b50,true); c.setUint16(4,20,true); c.setUint16(6,20,true);
    c.setUint16(8,0x0800,true); c.setUint16(14,0x21,true); c.setUint32(16,crc,true);
    c.setUint32(20,blob.size,true); c.setUint32(24,blob.size,true); c.setUint16(28,name.length,true);
    c.setUint32(42,offset,true);
    pieces.push(l.buffer,name,blob); central.push(c.buffer,name);
    offset+=30+name.length+blob.size;centralSize+=46+name.length;
  }
  if(offset+centralSize+22>=max)throw Error("El ZIP supera el límite de 4 GB. Descargá los cortes por separado.");
  const end=new DataView(new ArrayBuffer(22));
  end.setUint32(0,0x06054b50,true); end.setUint16(8,entries.length,true);
  end.setUint16(10,entries.length,true); end.setUint32(12,centralSize,true);end.setUint32(16,offset,true);
  return new Blob([...pieces,...central,end.buffer],{type:"application/zip"});
}
const zipBtn=node("button","btn quiet","Descargar toda la cola (.zip)");
zipBtn.type="button";zipBtn.hidden=true;
$("exportBtn").before(zipBtn);
let zipURL="",zipBusy=false,zipRevision=0;
zipBtn.onclick=async()=>{
  if(zipBusy||running||!results.length)return;
  const rev=zipRevision;
  zipBusy=true;zipBtn.disabled=true;zipBtn.textContent="Preparando ZIP…";
  try{
    if(!zipURL){
      const blob=await makeClipZip(results);
      if(rev!==zipRevision)return;
      zipURL=URL.createObjectURL(blob);
    }
    const a=node("a");a.href=zipURL;a.download="cortes.zip";document.body.append(a);a.click();a.remove();
  }catch(e){
    if(rev===zipRevision)$("exportStatus").textContent=e.message||"No se pudo preparar el ZIP. Podés descargar cada corte por separado.";
  }finally{
    if(rev===zipRevision){zipBusy=false;zipBtn.disabled=false;renderDownloads();}
  }
};
function renderDownloads(){
  const complete=results.length>0&&results.length===clips.length;
  zipBtn.hidden=running||!results.length;
  if(!zipBusy)zipBtn.textContent=complete?"Descargar toda la cola (.zip)":"Descargar cortes listos (.zip)";
  $("exportBtn").hidden=!running&&complete;
}
function clearResults(){for(const x of results)URL.revokeObjectURL(x.url);results=[];
  zipRevision++;zipBusy=false;zipBtn.disabled=false;if(zipURL){URL.revokeObjectURL(zipURL);zipURL="";}
  $("progress").hidden=true;$("progress").value=0;$("exportStatus").textContent="Cada corte queda como un archivo independiente.";
}
function draw(){
  $("count").textContent=clips.length;
  $("total").textContent=stamp(clips.reduce((sum,c)=>sum+c.b-c.a,0));
  $("emptyQueue").hidden=!!clips.length;
  const list=$("items");list.replaceChildren();
  clips.forEach((c,i)=>{
    const li=node("li"), head=node("div","clip-main");head.append(node("strong","",c.name),node("span","tag",String(i+1).padStart(2,"0")));li.append(head,node("p","clip-times",stamp(c.a)+" → "+stamp(c.b)));
    const actions=node("div","clip-actions");li.append(actions); list.append(li);
    btn(actions,"Ver",()=>startPreview(c.a,c.b),running);
    btn(actions,"Editar",()=>{if(editing===null)beforeEdit={lo,hi,name:n.value,time:pos()};editing=c.id;lo=c.a;hi=c.b;n.value=c.name;seekUI(c.a);lock();tell("Editando "+c.name+".");n.focus();},running);
    btn(actions,"↑",()=>{[clips[i-1],clips[i]]=[clips[i],clips[i-1]];clearResults();draw();},running||i===0).ariaLabel="Subir "+c.name;
    btn(actions,"↓",()=>{[clips[i],clips[i+1]]=[clips[i+1],clips[i]];clearResults();draw();},running||i===clips.length-1).ariaLabel="Bajar "+c.name;
    btn(actions,"Quitar",()=>{clips.splice(i,1); if(editing===c.id)resetRange();clearResults();draw();},running);
    const item=results.find(r=>r.id===c.id);
    if(item){const a=node("a","btn primary","Descargar "+item.ext.toUpperCase());a.href=item.url;a.download=item.filename;actions.append(a);}
  });
  lock();renderDownloads();
}
function saveCut(asNew=false){
  if(running||!valid()||(asNew&&editing===null))return;
  const insert=editing===null||asNew;
  const clip={name:n.value.trim()||suggestedName(),a:lo,b:hi,id:insert?next:editing};
  if(insert){clips.push(clip);next++;}
  else{const idx=clips.findIndex(c=>c.id===editing);if(idx<0)return;clips[idx]=clip;}
  clearResults();resetRange();draw();
  tell(clip.name+(asNew?" se añadió como corte nuevo. El original no cambió.":" quedó en la cola."));
}
$("addForm").onsubmit=e=>{e.preventDefault();saveCut();};
$("saveAsNew").onclick=()=>saveCut(true);
$("discardEdit").onclick=()=>{
  if(running||editing===null)return;
  const previous=beforeEdit;
  resetRange();
  if(previous){lo=previous.lo;hi=previous.hi;n.value=previous.name;seekUI(previous.time);lock();}
  tell("Cambios descartados. El corte original sigue en la cola.");
};
function filename(c,i,ext){
  let base=c.name.replace(/[<>:"/\\|?*\u0000-\u001f]/gu,"_").replace(/[. ]+$/u,"").trim()||"Corte";
  return String(i+1).padStart(2,"0")+" - "+base+"."+ext;
}
$("cancel").onclick=()=>{cancelled=true;activeAbort?.(new Error("Cancelada"));};
$("exportBtn").onclick=async()=>{
  if(!clips.length||running)return;
  if(typeof Worker!=="function"){
    $("exportStatus").textContent="Este navegador no permite exportar sin reproducción. Probá Chrome o Edge de escritorio.";return;
  }
  clearResults();running=true;cancelled=false;v.pause();playingRange=null;
  $("progress").hidden=false;draw();
  const aborter=new AbortController();
  const length=clips.reduce((sum,c)=>sum+c.b-c.a,0);
  const offsets=[];let elapsed=0;
  for(const c of clips){offsets.push(elapsed);elapsed+=c.b-c.a;}
  let worker=null,stopWorker=null;
  activeAbort=(error)=>{aborter.abort();stopWorker?.(error);};
  try{
    $("exportStatus").textContent="Preparando la exportación…";
    const inputFile=sourceFile||await fetch("demo.mp4",{signal:aborter.signal}).then(r=>{if(!r.ok)throw Error("No se pudo abrir el video de ejemplo.");return r.blob();});
    if(cancelled)throw Error("Cancelada");
    await new Promise((resolve,reject)=>{
      worker=new Worker("export-worker.mjs",{type:"module"});
      stopWorker=reject;
      worker.onerror=()=>reject(Error("No se pudo iniciar el exportador. Probá Chrome o Edge de escritorio actualizado."));
      worker.onmessage=({data:m})=>{
        const c=clips[m.i];
        if(m.kind==="error"){reject(Error(m.message));return;}
        if(m.kind==="done"){resolve();return;}
        if(!c)return;
        if(m.kind==="start")$("exportStatus").textContent="Exportando "+(m.i+1)+" de "+clips.length+": "+c.name;
        if(m.kind==="progress")$("progress").value=(offsets[m.i]+(c.b-c.a)*m.p)/length;
        if(m.kind==="clip"){
          const blob=new Blob([m.buffer],{type:m.ext==="mp4"?"video/mp4":"video/webm"});
          results.push({id:c.id,blob,url:URL.createObjectURL(blob),ext:m.ext,filename:filename(c,m.i,m.ext)});
          $("progress").value=(offsets[m.i]+c.b-c.a)/length;draw();
        }
      };
      worker.postMessage({file:inputFile,clips});
    });
    const webm=results.some(x=>x.ext==="webm");
    $("exportStatus").textContent=(results.length===1?"1 corte listo.":"Listos "+results.length+" cortes.")+
      (webm?" El navegador usó WebM donde no pudo generar MP4.":"")+
      " Descargalos juntos en un ZIP o por separado desde cada corte.";
  }catch(e){
    $("exportStatus").textContent=cancelled?"Exportación cancelada. Podés descargar los cortes terminados.":"Exportación interrumpida: "+e.message;
  }finally{worker?.terminate();activeAbort=null;running=false;draw();}
};
draw();
