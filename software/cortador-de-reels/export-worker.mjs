import {ALL_FORMATS,BlobSource,BufferTarget,Conversion,Input,Mp4OutputFormat,Output,WebMOutputFormat} from './vendor/mediabunny-1.66.4.mjs';

self.onmessage=async({data:{file,clips}})=>{
  const input=new Input({source:new BlobSource(file),formats:ALL_FORMATS});
  try{
    const video=await input.getPrimaryVideoTrack(), audio=await input.getPrimaryAudioTrack();
    if(!video)throw Error('El archivo no contiene una pista de video compatible.');
    const channels=audio?Math.min(2,await audio.getNumberOfChannels()):2;
    const formats=[
      {ext:'mp4',v:'avc',a:'aac',format:()=>new Mp4OutputFormat({fastStart:'in-memory'})},
      {ext:'webm',v:'vp8',a:'opus',format:()=>new WebMOutputFormat()},
      {ext:'webm',v:'vp9',a:'opus',format:()=>new WebMOutputFormat()}
    ];
    const attempts=formats.flatMap(spec=>['prefer-hardware','no-preference'].map(acceleration=>({...spec,acceleration})));
    let choices=attempts;
    for(let i=0;i<clips.length;i++){
      const clip=clips[i];let done=false, reason=null;
      postMessage({kind:'start',i});
      for(const spec of choices){
        let conversion=null;
        try {
          const target=new BufferTarget();
          const output=new Output({format:spec.format(),target});
          conversion=await Conversion.init({input,output,trim:{start:clip.a,end:clip.b},
            video:track=>track===video?{codec:spec.v,hardwareAcceleration:spec.acceleration,forceTranscode:true}:{discard:true},
            audio:track=>track===audio?{codec:spec.a,numberOfChannels:channels}:{discard:true},
            showWarnings:false});
          if(!conversion.isValid||!conversion.utilizedTracks.includes(video)||(audio&&!conversion.utilizedTracks.includes(audio))){
            throw Error('El navegador no puede codificar las pistas necesarias en '+spec.ext.toUpperCase()+'.');
          }
          let last=0;
          conversion.onProgress=p=>{if(p===1||p-last>=.025){last=p;postMessage({kind:'progress',i,p});}};
          await conversion.execute();
          const buffer=target.buffer;
          if(!(buffer instanceof ArrayBuffer)||!buffer.byteLength)throw Error('El corte quedó vacío.');
          postMessage({kind:'clip',i,ext:spec.ext,buffer},[buffer]);
          choices=[spec,...attempts.filter(item=>item!==spec)];
          done=true;break;
        }catch(e){
          reason=e?.message;
          if(conversion){try{await conversion.cancel();}catch{}}
        }
      }
      if(!done)throw Error('No se pudo exportar «'+clip.name+'». '+(reason||''));
    }
    postMessage({kind:'done'});
  }catch(e){postMessage({kind:'error',message:e?.message||'No se pudo procesar el archivo.'});}
  finally{input.dispose();}
};
