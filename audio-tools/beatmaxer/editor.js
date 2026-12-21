'use strict';
const S={track:null,bars:[],context:null,settings:{},start:0,duration:0,view:0,span:1,pos:0,page:0,filter:'all',playing:false,loop:false,metro:false};
const modal=$('modal');
let audio=null,src=null,clickOut=null,hitTimer=0,playFrom=0,playUntil=0,started=0,frame=0,segment=null;
let cleanDialog=null,modalLock=false,playToken=0,busy=false;
const audioContext=()=>{
  if(!audio)audio=new (window.AudioContext||window.webkitAudioContext)();
  if(audio.state==='suspended')audio.resume().catch(()=>{});
  return audio;
};
function refreshChannels(track){
  if(track.buffer)track.channels=Array.from({length:track.buffer.numberOfChannels},(_,i)=>track.buffer.getChannelData(i));
  return track.channels;
}
function buffer(track){
  if(track.buffer)return track.buffer;
  const a=audioContext(),ch=track.channels;
  const b=a.createBuffer(ch.length,ch[0].length,track.sr);
  ch.forEach((c,i)=>b.copyToChannel(c,i));track.buffer=b;
  track.channels=ch.map((c,i)=>b.getChannelData(i));
  return b;
}
function runWorker(input,options,progress){
  return new Promise((resolve,reject)=>{
    const js='const calc=('+makeAnalyzer.toString()+')();'+
    'onmessage=({data:{input,options}})=>{try{'+
    'let result=calc.analyze(input,options,p=>postMessage({progress:p}));'+
    'postMessage({result})}catch(e){postMessage({error:e.message})}}';
    let worker,url;
    const release=()=>{worker?.terminate();if(url)URL.revokeObjectURL(url)};
    const fallback=()=>{release();setTimeout(()=>{
      try{
        const result=Mapper.analyze(input,options,progress);resolve({result});
      }catch(e){reject(e)}
    },10)};
    try{
      url=URL.createObjectURL(new Blob([js],{type:'text/javascript'}));worker=new Worker(url);
      worker.onmessage=e=>{
        if(e.data.progress!=null){progress?.(e.data.progress);return}
        release();
        if(e.data.error)reject(new Error(e.data.error));else resolve(e.data);
      };
      worker.onerror=e=>{e.preventDefault();fallback()};
      worker.postMessage({input,options});
    }catch(e){fallback()}
  });
}
function setTrack(t,r,start,end,settings={}){
  pause();
  S.track=t;S.start=start;S.duration=end-start;S.bars=r.bars;S.context=r.context;S.settings=settings;S.key=r.key;
  S.pos=0;S.view=0;S.span=S.duration;S.page=0;S.filter='all';segment=null;
  $('filter').value='all';$('zoom').value=0;updateZoom();
  trackInfo();stats();rows();drawWave();
}
// The map and waveform are generated from the same WAV at build time.
// Start with a fresh working copy so edits never change the default map.
const demo={...DemoPreview.track,demo:true,peaks:Float32Array.from(atob(DemoPreview.wave),x=>x.charCodeAt(0)/255)};
function showDemo(){
  const {bars,key,context}=DemoPreview;
  setTrack(demo,{bars:bars.map(b=>({...b})),context:{...context},key},0,demo.duration);
}
async function demoFile(){
  const embedded=$('demoWave').textContent;
  let data;
  if(embedded){
    // The standalone HTML contains the original PCM file as base64.
    if(Uint8Array.fromBase64)data=Uint8Array.fromBase64(embedded);
    else{
      const raw=atob(embedded);
      data=new Uint8Array(raw.length);
      for(let i=0;i<raw.length;i++)data[i]=raw.charCodeAt(i);
    }
  }else{
    // GitHub Pages serves the original WAV in ordered, lossless parts.
    // Load them in parallel and restore the file before reading its samples.
    const parts=await Promise.all(Array.from({length:6},async (_,i)=>{
      const response=await fetch('demo/part-'+String(i).padStart(2,'0')+'.bin');
      if(!response.ok)throw Error('Demo audio unavailable.');
      return new Uint8Array(await response.arrayBuffer());
    }));
    data=new Uint8Array(parts.reduce((length,part)=>length+part.length,0));
    let pos=0;
    for(const part of parts){data.set(part,pos);pos+=part.length}
  }
  // Read the bundled 16-bit PCM with the same scaling as qa/cache.cjs.
  // Native browser decoders can round positive and negative samples differently.
  const {offset,frames}=DemoPreview.pcm;
  const {channelCount,sr}=demo;
  const view=new DataView(data.buffer,data.byteOffset,data.byteLength);
  if(view.getUint32(offset-8)!==0x64617461 || view.getUint32(offset-4,true)!==2*frames*channelCount ||
    offset+2*frames*channelCount>view.byteLength)throw Error('Unexpected demo audio.');
  const channels=Array.from({length:channelCount},(_,c)=>{
    const samples=new Float32Array(frames);
    for(let i=0,p=offset+c*2;i<frames;i++,p+=2*channelCount)samples[i]=view.getInt16(p,true)/32768;
    return samples;
  });
  return {channels,activity:Mapper.activity(channels,sr),peaks:peaksFor({channels,sr})};
}
let cachedJob;
function prepareDemo(){
  if(!cachedJob)cachedJob=demoFile().then(track=>{
    Object.assign(demo,track);
    $('demoWave').textContent='';
    if(S.track===demo){drawWave();miniatures()}
  }).catch(e=>{cachedJob=null;throw e});
  return cachedJob;
}
async function ready(){if(S.track===demo&&!demo.channels)await prepareDemo()}
function current(){return S.playing?clamp(playFrom+(audio.currentTime-started),playFrom,playUntil):S.pos}
// This gain is downstream of both click accents and independent of the song.
const clickSlider=$('clickVolume'),volumeKey='beatmaxer.metronome.volume';
function updateClickLevel(){
  const percent=clickSlider.value+'%';
  $('clickLevel').value=percent;
  clickSlider.setAttribute('aria-valuetext',percent);
  clickSlider.style.setProperty('--volume',percent);
  if(clickOut)clickOut.gain.setTargetAtTime(clickSlider.valueAsNumber/100,audio.currentTime,.005);
}
try{
  const saved=localStorage.getItem(volumeKey);
  if(saved!==null && /^([0-9]{1,2}|100)$/.test(saved))clickSlider.value=saved;
}catch{/* Storage can be unavailable in local files or private browsing. */}
clickSlider.addEventListener('input',updateClickLevel);
clickSlider.addEventListener('change',()=>{
  updateClickLevel();
  try{localStorage.setItem(volumeKey,clickSlider.value)}catch{}
});
updateClickLevel();
function stopClicks(){
  clearInterval(hitTimer);if(clickOut){clickOut.disconnect();clickOut=null}
}
function clickTrack(){
  stopClicks();
  if(!S.metro||!S.playing)return;
  const a=audioContext(),output=a.createGain();clickOut=output;output.gain.value=clickSlider.valueAsNumber/100;output.connect(a.destination);
  const events=[];
  for(const b of S.bars){
    const n=Mapper.meterBeats(b.meter);
    for(let i=0;i<n;i++){
      const t=Mapper.beatAt(b,i);
      if(t>=playFrom-.001&&t<playUntil-.001)events.push([t,i===0]);
    }
  }
  let k=0;
  function fill(){
    while(k<events.length&&events[k][0]<current()+.72){
      const [t,down]=events[k++],at=started+t-playFrom;
      if(at<a.currentTime-.02)continue;
      const osc=a.createOscillator(),env=a.createGain();
      osc.frequency.value=down?1568:988;osc.type='sine';
      env.gain.setValueAtTime(down?1:.65,at);env.gain.exponentialRampToValueAtTime(.001,at+.045);
      osc.connect(env).connect(output);osc.start(at);osc.stop(at+.055);
    }
  }
  fill();hitTimer=setInterval(fill,180);
}
function showPlay(){
  $('play').innerHTML=icon(S.playing?'pause':'play');
  $('play').setAttribute('aria-label',S.playing?'Pause':'Play');highlight();
}
function pause(){
  playToken++;
  if(!S.playing)return;
  S.pos=current();S.playing=false;cancelAnimationFrame(frame);
  if(src){src.onended=null;try{src.stop()}catch{}src.disconnect();src=null}
  stopClicks();showPlay();cursor();
}
function follow(){
  if(S.pos<S.view||S.pos>S.view+S.span-.0001&&S.view+S.span<S.duration-.0001){
    S.view=clamp(S.pos-S.span*.15,0,S.duration-S.span);drawWave();
  }else cursor();
}
async function play(){
  const token=++playToken;
  try{
    const a=audioContext();await a.resume();await ready();
    if(token!==playToken||modal.open)return;
    if(S.pos>=S.duration-.004)S.pos=0;
    if(segment!==null&&(S.pos<S.bars[segment].start||S.pos>=S.bars[segment].start+S.bars[segment].length-.005))segment=null;
    playFrom=S.pos;playUntil=segment===null?S.duration:Math.min(S.duration,S.bars[segment].start+S.bars[segment].length);
    src=a.createBufferSource();src.buffer=buffer(S.track);src.connect(a.destination);
    started=a.currentTime+.035;S.playing=true;
    src.onended=()=>{
      if(token!==playToken)return;
      const repeat=S.loop,restart=segment===null?0:S.bars[segment].start;
      pause();S.pos=restart;follow();highlight();
      if(repeat)play();else segment=null;
    };
    src.start(started,S.start+playFrom,playUntil-playFrom);
    showPlay();clickTrack();
    let last=idAt(S.pos);
    const step=()=>{
      if(!S.playing||token!==playToken)return;
      S.pos=current();follow();const i=idAt(S.pos);
      if(i!==last){
        if(S.filter==='all'&&i>=0&&S.page===Math.floor(Math.max(0,last)/pageSize)&&S.page!==Math.floor(i/pageSize)){
          S.page=Math.floor(i/pageSize);rows();
        }else highlight();last=i;
      }
      frame=requestAnimationFrame(step);
    };
    step();
  }catch(e){pause();tell('Playback could not start. Check audio permissions and try again.')}
}
function seek(t,resume=S.playing,updatePage=true){
  pause();segment=null;S.pos=clamp(t,0,S.duration);
  if(updatePage&&S.filter==='all'&&idAt(S.pos)>=0&&S.page!==Math.floor(idAt(S.pos)/pageSize)){
    S.page=Math.floor(idAt(S.pos)/pageSize);rows();
  }
  follow();highlight();if(resume)play();
}
function toggle(){if(S.playing)pause();else play()}
$('play').onclick=toggle;
$('loop').onclick=()=>{$('loop').setAttribute('aria-pressed',String(S.loop=!S.loop))};
$('metro').onclick=()=>{$('metro').setAttribute('aria-pressed',String(S.metro=!S.metro));clickTrack()};
$('prev').onclick=()=>{
  const i=idAt(S.pos);
  seek(i<0?0:S.pos-S.bars[i].start>.25?S.bars[i].start:S.bars[i-1]?.start||0);
};
$('next').onclick=()=>seek(S.bars[idAt(S.pos)+1]?.start??S.duration);
$('filter').onchange=()=>{S.page=0;S.filter=$('filter').value;rows()};
function page(d){S.page+=d;rows();if(document.querySelector('.map').getBoundingClientRect().top<0)document.querySelector('.map').scrollIntoView({block:'start'})}
$('pageprev').onclick=()=>page(-1);$('pagenext').onclick=()=>page(1);
$('rows').onclick=e=>{
  const tr=e.target.closest('tr');if(!tr)return;
  const i=+tr.dataset.index;
  if(e.target.closest('.edit'))return editBar(i);
  if(e.target.closest('.audition')){
    if(S.playing&&idAt(S.pos)===i){pause();return}
    seek(S.bars[i].start,false,false);segment=i;play();
  }else seek(S.bars[i].start,S.playing,false);
};
function updateZoom(){
  const z=+$('zoom').value;
  $('zoom').style.setProperty('--amount',z+'%');
  const frac=(S.pos-S.view)/S.span;
  S.span=S.duration/Math.pow(Math.max(1,Math.min(300,S.duration/1.2)),z/100);
  S.view=clamp(S.pos-S.span*clamp(frac,.12,.88),0,S.duration-S.span);
  $('out').disabled=!z;$('in').disabled=z===100;$('zoom').setAttribute('aria-valuetext',(S.duration/S.span).toFixed(1)+' times');
  drawWave();
}
$('zoom').oninput=updateZoom;
$('in').onclick=()=>{$('zoom').value=+$('zoom').value+20;updateZoom()};
$('out').onclick=()=>{$('zoom').value=+$('zoom').value-20;updateZoom()};
$('scroll').oninput=()=>{S.view=(S.duration-S.span)*$('scroll').value/10000;drawWave()};
function fraction(e,el){
  const r=el.getBoundingClientRect();return clamp((e.clientX-r.left)/r.width,0,1);
}
let scrub=false,scrubPlay=false;
$('surface').onpointerdown=e=>{
  if(e.button!==0)return;
  scrub=true;scrubPlay=S.playing;pause();$('surface').setPointerCapture(e.pointerId);
  seek(S.view+fraction(e,$('surface'))*S.span,false);$('hoverCursor').hidden=true;
};
$('surface').onpointermove=e=>{
  const f=fraction(e,$('surface')),t=S.view+f*S.span;
  if(scrub){S.pos=t;cursor();return}
  if(e.pointerType==='touch')return;
  const hover=$('hoverCursor');hover.hidden=false;hover.style.left=f*100+'%';
  const span=hover.firstElementChild;span.textContent=time(t);
  span.style.transform='translateX('+(f<.11?'0':f>.89?'-100%':'-50%')+')';
};
$('surface').onpointerleave=()=>$('hoverCursor').hidden=true;
$('surface').onpointerup=$('surface').onpointercancel=()=>{if(scrub){scrub=false;seek(S.pos,scrubPlay)}};
new ResizeObserver(()=>{drawWave();miniatures();if($('trimwave'))paintTrim()}).observe($('wavebox'));
document.fonts.ready.then(drawWave);
function closeDialog(){
  cleanDialog?.();cleanDialog=null;modalLock=false;
  if(modal.open)modal.close();$('content').replaceChildren();$('toast').hidden=true;
}
function dialog(title,html,wide=false,locked=false){
  pause();cleanDialog?.();cleanDialog=null;
  modalLock=locked;modal.classList.toggle('wide',wide);
  $('dialogTitle').textContent=title;$('content').innerHTML=html;$('close').hidden=locked;
  if(!modal.open)modal.showModal();
  for(const btn of $('content').querySelectorAll('[data-close]'))btn.onclick=closeDialog;
}
$('close').onclick=closeDialog;
modal.oncancel=e=>{e.preventDefault();if(!modalLock)closeDialog()};
modal.onclick=e=>{if(e.target===modal&&!modalLock){
  const r=modal.getBoundingClientRect();
  if(e.clientX<r.left||e.clientY<r.top||e.clientY>r.bottom||e.clientX>r.right)closeDialog();
}};
function fail(msg){dialog('Couldn’t finish', '<p>'+safeText(msg)+'</p><div class="dialog-actions"><button data-close>Close</button><button id="tryAgain" class="primary">Choose audio</button></div>');$('tryAgain').onclick=()=>{$('file').click()}}
function progress(title,desc){
  dialog(title,'<p id="doing">'+desc+'</p><div class="progress" role="progressbar" aria-label="Progress"><b id="done"></b></div>',false,true);
  return p=>{if($('done')){$('done').style.width=clamp(100*p,3,100)+'%';$('done').parentElement.setAttribute('aria-valuenow',Math.round(p*100))}};
}
function choose(){
  dialog('Upload audio','<div class="drop">'+icon('upload')+'<h3>Drop an audio file here</h3><small>MP3, WAV, AAC or M4A</small><button id="choose" class="primary">Choose file</button></div><div class="line"><span>Processed on this device</span><button class="flat" id="loadDemo">Load demo track</button></div>');
  $('choose').onclick=()=>$('file').click();
  $('loadDemo').onclick=async()=>{
    progress('Loading demo','Preparing the original recording…');
    try{await prepareDemo();showDemo();closeDialog()}catch{fail('The demo could not be loaded. Please try another file.')}
  };
}
$('upload').onclick=choose;
$('file').onchange=e=>{const f=e.target.files[0];e.target.value='';if(f)importAudio(f)};
let drag=0;
window.addEventListener('dragenter',e=>{if(!e.dataTransfer.types.includes('Files'))return;e.preventDefault();if(!modal.open&&!busy){drag++;$('drag').hidden=false}});
window.addEventListener('dragleave',()=>{if(--drag<=0){drag=0;$('drag').hidden=true}});
window.addEventListener('dragover',e=>{e.preventDefault();if(e.dataTransfer)e.dataTransfer.dropEffect='copy'});
window.addEventListener('drop',e=>{
  e.preventDefault();drag=0;$('drag').hidden=true;
  if(e.dataTransfer.files[0]&&!busy&&!modalLock)importAudio(e.dataTransfer.files[0]);
});
async function decode(file){
  const format=file.name.split('.').at(-1).toUpperCase();
  if(!['MP3','WAV','AAC','M4A'].includes(format))throw Error('Choose an MP3, WAV, AAC or M4A recording.');
  if(!file.size)throw Error('That file is empty.');
  if(file.size>520*1024*1024)throw Error('The file exceeds 520 MB. Choose a smaller recording.');
  const bytes=await file.arrayBuffer();
  let sr=44100,buf=null,channels;
  if(format==='WAV'&&bytes.byteLength>=44){
    const v=new DataView(bytes);
    for(let p=12;p+16<bytes.byteLength;){
      const size=v.getUint32(p+4,true);
      if(v.getUint32(p)===0x666d7420){const hz=v.getUint32(p+12,true);if(hz>=8000&&hz<=96000)sr=hz;break}
      p+=8+size+(size&1);
    }
  }
  try{
    const offline=new OfflineAudioContext(2,1,sr);
    buf=await offline.decodeAudioData(format==='AAC'?bytes.slice(0):bytes);
    channels=Array.from({length:buf.numberOfChannels},(_,i)=>buf.getChannelData(i));sr=buf.sampleRate;
  }catch{
    if(format==='AAC'){
      try{const raw=RawAAC.decode(new Uint8Array(bytes));channels=raw.channels;sr=raw.sampleRate}
      catch{throw Error('Could not read this AAC stream. Try a raw AAC-LC file or an unprotected WAV.')}
    }else throw Error('This recording could not be decoded. Check that it is a valid, unprotected audio file.');
  }
  if(!channels?.length||!channels[0].length||channels.length>8)throw Error('Use a recording with one to eight audio channels.');
  const duration=channels[0].length/sr;
  if(duration<.5)throw Error('Select a longer recording. The minimum selection is half a second.');
  if(duration>1800)throw Error('Select a recording up to 30 minutes long.');
  const track={name:file.name.replace(/\.[^.]*$/,'')||'Untitled',format,channels,buffer:buf,channelCount:channels.length,sr,duration};
  track.activity=Mapper.activity(channels,sr);
  if(track.activity.silent)throw Error('This file contains only silence. Choose a recording with an audible beat.');
  track.peaks=peaksFor(track);
  return track;
}
async function importAudio(file){
  if(busy)return;
  busy=true;
  const report=progress('Reading audio','Decoding the recording on this device…');report(.18);
  try{
    const track=await decode(file);report(.98);busy=false;
    const {start,end}=track.activity;
    if((start>0||end<track.duration)&&end-start>=.5)trim(track,true);
    else await mapAudio(track,0,track.duration);
  }catch(e){busy=false;fail(e.message)}
}
async function mapAudio(t,a,b,settings={}){
  busy=true;
  const report=progress('Analyzing audio','Finding drum hits and note attacks…');
  try{
    await new Promise(r=>setTimeout(r,26));
    const input=Mapper.proxy(refreshChannels(t),t.sr,a,b);
    const {result}=await runWorker(input,settings,p=>{
      report(p);if($('doing')&&p>.5)$('doing').textContent=p>=.9?'Estimating the key…':p>.78?'Scoring the measure grid…':'Following the tempo and finding downbeats…';
    });
    setTrack(t,result,a,b,settings);closeDialog();
    tell('Mapped '+result.bars.length+' measures · '+Math.round(Project.average(result.bars))+'% overall confidence');
  }catch(e){fail('Unable to analyze this selection. Try a shorter passage.')}finally{busy=false}
}
let cut=null;
function paintTrim(keepFields=false){
  if(!cut||!$('trimwave'))return;
  const {t,a,b}=cut,{g,w,h}=canvas($('trimwave'));if(!g)return;
  const l=a/t.duration,r=b/t.duration;
  paintAudio(g,w,6,h-12,t.peaks,0,1,'#415eed','trim');
  g.fillStyle='#e1e6f4cc';g.fillRect(0,0,l*w,h);g.fillRect(r*w,0,(1-r)*w,h);
  $('handleA').style.left=100*l+'%';$('handleB').style.left=100*r+'%';
  if(!keepFields){$('start').value=time(a);$('end').value=time(b)}
  $('kept').textContent=time(b-a)+' selected';
}
function trim(t,isNew=false){
  const a=isNew?t.activity.start:S.start,b=isNew?t.activity.end:S.start+S.duration;
  dialog('Trim audio','<p>'+(isNew?'Quiet edges detected. The suggested range is selected.':'Drag either handle or enter the exact start and end times.')+'</p>'+
    '<div id="trimzone"><div id="trimplot"><canvas id="trimwave"></canvas><span id="trimhead" hidden></span><span class="handle" id="handleA"></span><span class="handle" id="handleB"></span></div></div>'+
    '<div class="group"><label class="field">Start<input id="start" inputmode="decimal"></label><label class="field">End<input id="end" inputmode="decimal"></label></div>'+
    '<div class="trimactions"><button id="testStart">'+icon('play')+'Hear start</button><button id="testEnd">'+icon('play')+'Hear end</button><button id="detect" class="flat">Trim silence</button></div>'+
    '<div class="error" id="problem" hidden></div><div class="small" style="margin-top:13px" id="kept"></div>'+
    '<div class="dialog-actions"><button id="reset" class="flat left">Full track</button><button data-close>Cancel</button><button class="primary" id="apply">'+(isNew?'Analyze audio':'Apply & remap')+'</button></div>',true);
  cut={t,a,b};paintTrim();
  let preview=null,animation=null,edge=null;
  function stop(){
    if(preview){preview.onended=null;try{preview.stop()}catch{}preview.disconnect();preview=null}
    cancelAnimationFrame(animation);
    if($('trimhead')){$('trimhead').hidden=true;$('testStart').innerHTML=icon('play')+'Hear start';$('testEnd').innerHTML=icon('play')+'Hear end'}
  }
  cleanDialog=()=>{stop();cut=null};
  function range(a,b){
    stop();$('problem').hidden=true;
    cut.a=Math.max(0,Math.round(a*t.sr)/t.sr);cut.b=Math.min(t.duration,Math.round(b*t.sr)/t.sr);
    paintTrim();
  }
  function validate(){
    let a=parseTime($('start').value),b=parseTime($('end').value);
    if(!Number.isFinite(a)||!Number.isFinite(b)||a<0||b>t.duration+.0006||b-a<.4995){
      $('problem').textContent='Use seconds or mm:ss.sss. Keep at least 0.5 seconds within the track.';$('problem').hidden=false;return false;
    }
    if(Math.abs(a-cut.a)<=.00051)a=cut.a;if(Math.abs(b-cut.b)<=.00051)b=cut.b;
    if(Math.abs(b-t.duration)<.00051)b=t.duration;
    range(a,b);return true;
  }
  $('start').onchange=$('end').onchange=validate;
  $('start').oninput=$('end').oninput=()=>{
    const a=parseTime($('start').value),b=parseTime($('end').value);
    if(Number.isFinite(a)&&b<=t.duration+.0006&&b-a>=.4995){
      stop();cut.a=a;cut.b=Math.min(b,t.duration);paintTrim(true);
    }
  };
  function dragTrim(e){
    if(!edge)return;
    const v=fraction(e,$('trimplot'))*t.duration;
    if(edge==='a')range(clamp(v,0,cut.b-.5),cut.b);else range(cut.a,clamp(v,cut.a+.5,t.duration));
  }
  $('trimplot').onpointerdown=e=>{
    const v=fraction(e,$('trimplot'))*t.duration;
    edge=e.target.id==='handleA'?'a':e.target.id==='handleB'?'b':Math.abs(v-cut.a)<Math.abs(v-cut.b)?'a':'b';
    $('trimplot').setPointerCapture(e.pointerId);dragTrim(e);
  };
  $('trimplot').onpointermove=dragTrim;
  $('trimplot').onpointerup=$('trimplot').onpointercancel=()=>{edge=null};
  function previewEdge(last){
    if(preview){stop();return}
    if(!validate())return;
    const ctx=audioContext();
    preview=ctx.createBufferSource();preview.buffer=buffer(t);preview.connect(ctx.destination);
    const at=last?Math.max(cut.a,cut.b-3):cut.a,base=ctx.currentTime;
    preview.onended=stop;preview.start(base,at,Math.min(cut.b-at,3));
    $(last?'testEnd':'testStart').innerHTML=icon('pause')+'Stop';
    function draw(){
      if(!preview)return;
      $('trimhead').hidden=false;$('trimhead').style.left=100*(at+ctx.currentTime-base)/t.duration+'%';animation=requestAnimationFrame(draw);
    }
    draw();
  }
  $('testStart').onclick=()=>previewEdge(false);$('testEnd').onclick=()=>previewEdge(true);
  $('reset').onclick=()=>range(0,t.duration);
  $('detect').onclick=()=>{
    if(t.activity.end-t.activity.start<.5||t.activity.start===0&&t.activity.end===t.duration){
      $('problem').hidden=false;$('problem').textContent='No long silent edges found. You can still adjust the handles.';return;
    }
    range(t.activity.start,t.activity.end);
  };
  $('apply').onclick=()=>{
    if(!validate())return;
    const settings=isNew?{}:{...S.settings,first:null};
    mapAudio(t,cut.a,cut.b,settings);
  };
}
$('trim').onclick=async()=>{
  try{await ready();if(!modal.open)trim(S.track)}
  catch{tell('The demo audio could not be loaded. Please retry or upload a recording.')}
};
const meters=['4/4','3/4','2/4','5/4','7/4','6/8','9/8','12/8','5/8','7/8'];
function options(selected,auto=true){
  const list=auto?['auto',...meters]:meters.includes(selected)?meters:[selected,...meters];
  return list.map(m=>'<option value="'+m+'" '+(m===selected?'selected':'')+'>'+(m==='auto'?'Auto-detect':m)+'</option>').join('');
}
$('settings').onclick=async()=>{
  if(modal.open)return;
  const opt=S.settings;
  dialog('Map settings','<p>Leave these fields on automatic, or guide the analysis if the pulse or first beat sounds off.</p>'+
    '<div class="group"><label class="field">Time signature<select id="meter">'+options(opt.meter||'auto')+'</select></label>'+
    '<label class="field">Tempo hint (BPM)<input type="number" min="40" max="260" step=".1" placeholder="Auto-detect" id="hint" value="'+(opt.bpm||'')+'"></label></div>'+
    '<label class="half-option"><input type="checkbox" id="halfTime" aria-describedby="halfHelp" '+(opt.halfTime?'checked':'')+'>Half time</label>'+
    '<small id="halfHelp">Count every other beat without slowing the audio. A 140 BPM reading becomes 70 BPM.</small>'+
    '<label class="field">First downbeat<input id="first" value="'+(opt.first!=null?time(opt.first):'')+'" placeholder="Auto-detect"><small>Enter seconds or mm:ss.sss from the trimmed start.</small></label>'+
    '<div class="line"><button class="flat" id="usePos">Use playhead · '+time(S.pos)+'</button><button class="flat" id="clearHints">Reset to auto</button></div>'+
    '<div class="panel small">The tempo hint applies before Half time. Reanalyzing replaces individual measure edits.</div><div class="error" id="problem" hidden></div>'+
    '<div class="dialog-actions"><button data-close>Cancel</button><button class="primary" id="remap">Reanalyze</button></div>');
  $('usePos').onclick=()=>$('first').value=time(S.pos);
  $('clearHints').onclick=()=>{$('first').value='';$('hint').value='';$('meter').value='auto';$('halfTime').checked=false};
  $('remap').onclick=async()=>{
    const bpm=Number($('hint').value)||null,first=$('first').value.trim()?parseTime($('first').value):null;
    const meter=$('meter').value;
    const pulse=meter==='auto'?bpm:bpm*Mapper.meterBeats(meter)/Mapper.quarters(meter);
    if((first!==null&&(!Number.isFinite(first)||first>=S.duration-.1))||($('hint').value!==''&&(!bpm||bpm<40||bpm>260||pulse<37||pulse>300))){
      $('problem').hidden=false;$('problem').textContent='Use a downbeat within the clip and a 40–260 BPM hint with a trackable pulse for this meter.';return;
    }
    const settings={meter,bpm,first,halfTime:$('halfTime').checked};
    if(S.track===demo&&!demo.channels){
      progress('Loading demo','Preparing the recording…');
      try{await ready()}catch{fail('The demo audio could not be loaded. Please retry or upload a recording.');return}
    }
    mapAudio(S.track,S.start,S.start+S.duration,settings);
  };
};
async function editBar(i){
  if(modal.open)return;
  const b=S.bars[i],next=S.bars[i+1],prev=S.bars[i-1];
  dialog('Measure '+pad(i+1),'<p>Set the downbeat and meter. The tempo follows the space between downbeats.</p>'+
    '<div class="group"><label class="field">Start time<input id="barStart" value="'+time(b.start)+'"></label>'+
    '<label class="field">Time signature<select id="barMeter">'+options(b.meter,false)+'</select></label></div>'+
    '<div class="group"><label class="field">'+(next?'Next downbeat':'Full measure end')+'<input id="barEnd" value="'+time(b.start+b.length)+'"></label>'+
    '<label class="field">Tempo (BPM)<input type="number" id="barBpm" value="'+Project.tempo(b).toFixed(3)+'" min="20" max="500" step=".01"></label></div>'+
    '<details id="holdDetails"'+(b.hold?' open':'')+'><summary>Beat hold'+(b.hold?' · Check timing':'')+'</summary>'+
    '<div class="group"><label class="field">Held beat<select id="heldBeat"></select></label>'+
    '<label class="field">Extra seconds<input type="number" id="extraTime" min="0" step=".001" value="'+(b.hold?.extra||0).toFixed(3)+'"></label></div>'+
    '<small>Only this beat lasts longer. BPM applies to the regular pulse. Set extra seconds to 0 to space all beats evenly.</small></details>'+
    '<div class="panel small">Changing the tempo moves the end of this measure. Neighboring measures share those boundaries. Their confidence scores update too.</div>'+
    '<div id="problem" class="error" hidden></div><div class="dialog-actions"><button data-close>Cancel</button><button class="primary" id="saveBar">Save measure</button></div>');
  const read=(id,orig)=>$(id).value===time(orig)?orig:parseTime($(id).value);
  const extraTime=()=>$('extraTime').value===(b.hold?.extra||0).toFixed(3)?b.hold?.extra||0:$('extraTime').valueAsNumber;
  function listBeats(selected){
    const n=Mapper.meterBeats($('barMeter').value);
    $('heldBeat').innerHTML=Array.from({length:n},(_,k)=>'<option value="'+k+'">Beat '+(k+1)+'</option>').join('');
    $('heldBeat').value=String(Math.min(selected??n-1,n-1));
  }
  listBeats(b.hold?.beat);
  let viaTempo=false;
  function sync(){
    viaTempo=false;
    const length=read('barEnd',b.start+b.length)-read('barStart',b.start)-extraTime();
    $('barBpm').value=length>0?(60*Mapper.quarters($('barMeter').value)/length).toFixed(3):'';
  }
  $('barStart').oninput=$('barEnd').oninput=$('extraTime').oninput=sync;
  $('barMeter').onchange=()=>{listBeats(extraTime()?+$('heldBeat').value:null);sync()};
  $('barBpm').oninput=()=>{
    viaTempo=true;const start=read('barStart',b.start),v=+$('barBpm').value;
    if(v>0&&Number.isFinite(start+extraTime()))$('barEnd').value=time(start+60*Mapper.quarters($('barMeter').value)/v+extraTime());
  };
  $('saveBar').onclick=()=>{
    const start=read('barStart',b.start),meter=$('barMeter').value;
    const extra=extraTime();
    if(!Number.isFinite(extra)||extra<0){
      $('problem').hidden=false;$('problem').textContent='Enter zero or a positive number of extra seconds.';return;
    }
    const end=viaTempo?start+60*Mapper.quarters(meter)/(+$('barBpm').value)+extra:read('barEnd',b.start+b.length);
    const hold=extra?{beat:+$('heldBeat').value,extra}:null;
    const edits=[{...b,start,length:end-start,meter,hold,split:viaTempo||meter!==b.meter?null:b.split}];
    if(prev)edits.push({...prev,length:start-prev.start});
    if(next)edits.push({...next,start:end,length:next.start+next.length-end,restart:!!hold});
    if(start<0||start>=S.duration||next&&end>=S.duration||!next&&end<S.duration-.04||edits.some(p=>!Number.isFinite(Project.tempo(p))||Project.tempo(p)<20||Project.tempo(p)>500)){
      $('problem').hidden=false;$('problem').textContent='Keep downbeats in order, tempos between 20 and 500 BPM, and the last measure long enough to cover the audio.';return;
    }
    const targets=[b,prev,next].filter(Boolean);
    edits.forEach((p,k)=>Object.assign(targets[k],p));
    Mapper.rescore(S.bars,S.context);
    segment=null;closeDialog();seek(start,false,false);stats();rows();drawWave();tell('Measure '+(i+1)+' updated');
  };
}
function help(){
  dialog('How it works','<h3>Choose a recording</h3><p>Upload or drop an MP3, WAV or AAC file onto the page. If there’s silence at the edges, check the suggested trim. Your audio stays in this browser.</p>'+
  '<h3>Listen to the map</h3><p>Turn on the metronome and press play. Use Volume to adjust the click independently of the song. The higher click marks each downbeat. Click the waveform to seek, or play an individual measure from the table.</p>'+
  '<h3>Correct a doubled tempo</h3><p>In Map settings, check Half time and select Reanalyze. The click, measures and REAPER grid follow every other beat. Uncheck it and reanalyze to restore the original count.</p>'+
  '<h3>Read the guessed key</h3><p>Beatmaxer estimates one major or minor key from the selected audio. Songs that change key or share notes with a relative key can be ambiguous. Trim to one section to check it separately.</p>'+
  '<h3>Check uncertain passages</h3><p>Filter for scores under 80%. Yellow shading shows extra time on a held beat. The pencil lets you adjust the hold or remove it by setting extra seconds to 0. Use Map settings for a different meter, tempo hint or first downbeat.</p>'+
  '<h3>Open in REAPER</h3><p>Extract the ZIP and open the .RPP beside its WAV. The tempo grid follows the recording. The second track is empty and ready for MIDI.</p>'+
  '<div class="dialog-actions"><button class="primary" data-close>Got it</button></div>');
}
$('help').onclick=help;
$('docs').onclick=()=>{
  dialog('Technical docs',$('docsTemplate').innerHTML,true);
  // The normal dialog pauses playback. Use that exact position and the
  // edited map, including the current hold and half-time timing.
  const i=Math.max(0,idAt(S.pos)),bar=S.bars[i],n=Mapper.meterBeats(bar.meter);
  const extra=bar.hold?.extra||0,seconds=bar.length.toFixed(3);
  $('docMeasure').textContent='Measure '+pad(i+1)+' · '+bar.meter+(S.settings.halfTime?' · Half time':'');
  $('docStart').textContent='Starts at '+time(bar.start);
  const pulses=$('docPulses');
  for(let k=0;k<n;k++){
    const length=Mapper.beatAt(bar,k+1)-Mapper.beatAt(bar,k);
    const pulse=document.createElement('li'),duration=document.createElement('span');
    pulse.style.flexGrow=length;
    const held=bar.hold?.beat===k;
    if(held)pulse.className='held';
    const label='Pulse '+(k+1)+(held?' (held)':'')+' · '+length.toFixed(3)+' s';
    pulse.title=label;pulse.setAttribute('aria-label',label);
    duration.textContent=Math.round(length*1000)+' ms';
    pulse.append(String(k+1),duration);pulses.append(pulse);
  }
  const divisor=extra?'('+seconds+' − '+extra.toFixed(3)+')':seconds;
  $('docFormula').textContent='60 × '+Mapper.quarters(bar.meter)+' ÷ '+divisor+' s ≈ '+Project.tempo(bar).toFixed(2)+' BPM';
  modal.scrollTop=0;
};
$('explain').onclick=()=>{
  const n=S.bars.filter(b=>b.confidence<80).length;
  dialog('About confidence','<p>Each score checks beat timing and whether the accents in nearby measures support beat one. Holds and unclear downbeats are marked for review. Overall confidence is the average of all measure scores.</p>'+
    '<div class="panel"><div class="line"><span>Mean of '+S.bars.length+' measure scores</span><strong>'+Project.average(S.bars).toFixed(2)+'%</strong></div><div class="line"><span>Below 80%</span><strong>'+n+' measures</strong></div></div>'+
    '<p>The percentage is a fit score. A clear rhythm can still have a different meter or a half-time interpretation. Listen with the click to confirm.</p>'+
    '<div class="dialog-actions"><button data-close>Close</button>'+(n?'<button class="primary" id="review">Review measures</button>':'')+'</div>');
  if($('review'))$('review').onclick=()=>{closeDialog();$('filter').value='low';$('filter').onchange();document.querySelector('.map').scrollIntoView({block:'start'})};
};
$('shortcuts').onclick=()=>dialog('Keyboard shortcuts','<div class="panel">'+[['Play or pause','Space'],['Previous or next measure','←   →'],['Go to the start','Home'],['Toggle the metronome','M'],['Toggle loop playback','L'],['Zoom out or in','−   +'],['Close a dialog','Esc']].map(([desc,key])=>'<div class="line">'+desc+'<kbd>'+key+'</kbd></div>').join('')+'</div><div class="dialog-actions"><button data-close>Close</button></div>');
document.addEventListener('keydown',e=>{
  if(modal.open||e.ctrlKey||e.metaKey||e.altKey||['INPUT','SELECT','TEXTAREA'].includes(e.target.tagName))return;
  if(e.code==='Space'&&e.target.tagName==='BUTTON'&&e.target.matches(':focus-visible')&&e.target.id!=='play')return;
  const fn=({' ':toggle,arrowleft:()=>$('prev').click(),arrowright:()=>$('next').click(),home:()=>seek(0),l:()=>$('loop').click(),m:()=>$('metro').click(),'-':()=>$('out').click(),'+':()=>$('in').click(),'=':()=>$('in').click()})[e.key.toLowerCase()];
  if(fn){e.preventDefault();if(!e.repeat||e.key!==' ')fn()}
});
$('export').onclick=()=>{
  const {track,bars,start,duration}=S;
  const base=Project.safe(track.name),lead=Project.layout(bars).lead;
  const mb=duration*track.sr*track.channelCount*3/1048576;
  dialog('Export to REAPER','<p>One ZIP contains your project and the selected audio. Extract both files into the same folder, then open the .RPP in REAPER.</p>'+
    '<div class="panel"><div class="line"><span>'+icon('file')+'<strong>'+safeText(base)+'.RPP</strong></span></div>'+
    '<div class="line"><span>'+icon('pulse')+'<strong>'+safeText(base)+'.wav</strong></span></div></div>'+
    '<p class="small">Includes '+bars.length+' mapped measures with tempo and time signature markers, '+bars.length+' regular confidence markers, a 24-bit WAV and a blank MIDI track.</p>'+
    (bars.some(b=>b.hold)?'<p class="small">Extra tempo points stretch held beats in the MIDI grid. The audio keeps its original timing.</p>':'')+
    (lead?'<p class="small">A lead-in of '+lead+' measure'+(lead===1?'':'s')+' preserves the audio before the first downbeat.</p>':'')+
    '<div class="dialog-actions"><button data-close>Cancel</button><button class="primary" id="download">'+icon('download')+'Download ZIP · '+mb.toFixed(1)+' MB</button></div>');
  $('download').onclick=async()=>{
    busy=true;const report=progress('Building project','Writing the WAV and REAPER tempo map…');
    try{
      await ready();
      refreshChannels(track);
      const zip=await Project.bundle(track,bars,start,start+duration,report);
      const url=URL.createObjectURL(zip),link=document.createElement('a');
      link.href=url;link.download=base+' - REAPER.zip';document.body.appendChild(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),120000);
      closeDialog();tell('ZIP ready. Extract both files together, then open the .RPP.');
    }catch(e){fail('Could not create the ZIP. Try a shorter selection or free up memory.')}finally{busy=false}
  };
};
showDemo();
prepareDemo().catch(()=>{if(S.track===demo)tell('The demo could not be prepared. You can still upload a recording.')});
