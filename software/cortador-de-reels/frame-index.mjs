import {ALL_FORMATS,BlobSource,EncodedPacketSink,Input} from './vendor/mediabunny-1.66.4.mjs';

self.onmessage=async({data:{file,duration}})=>{
  let input;
  try{
    const blob=file||await fetch('demo.mp4').then(r=>{
      if(!r.ok)throw Error('No se pudo abrir el ejemplo.');
      return r.blob();
    });
    input=new Input({source:new BlobSource(blob),formats:ALL_FORMATS});
    const track=await input.getPrimaryVideoTrack();
    if(!track)throw Error('No se encontró video.');
    const sink=new EncodedPacketSink(track);
    const options={metadataOnly:true};
    const times=[];
    for(let p=await sink.getFirstPacket(options);p;p=await sink.getNextPacket(p,options)){
      if(Number.isFinite(p.timestamp)&&p.timestamp>=0&&p.timestamp<duration)times.push(p.timestamp);
    }
    // Encoded packets can be in decode order (e.g. H.264 B-frames).
    times.sort((a,b)=>a-b);
    const frames=Float64Array.from(times.filter((t,i)=>i===0||t>times[i-1]));
    if(!frames.length)throw Error('No se encontraron fotogramas.');
    postMessage(frames,[frames.buffer]);
  }catch{
    postMessage(null);
  }finally{
    input?.dispose();
  }
};
