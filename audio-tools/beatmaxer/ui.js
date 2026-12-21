'use strict';
const $=id=>document.getElementById(id);
const paths={
  help:'<circle cx="12" cy="12" r="9.5"/><path d="M9.35 9.15a2.69 2.69 0 0 1 5.34.45c0 2.45-2.69 2.3-2.69 4.35M12 17h.01"/>',
  info:'<circle cx="12" cy="12" r="9.3"/><path d="M12 16v-5M12 7.7h.01"/>',
  upload:'<path d="M12 15V3m-5 5 5-5 5 5M4 14v5a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-5"/>',
  download:'<path d="M12 3v12m-5-5 5 5 5-5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  scissors:'<circle cx="6" cy="6" r="3.15"/><circle cx="6" cy="18" r="3.15"/><path d="M8.35 8.35 20 20M8.35 15.65 20 4"/>',
  prev:'<path d="M5 5v14M19.3 5.7a1 1 0 0 0-1.6-.87L8.4 11.2a1 1 0 0 0 0 1.6l9.3 6.37a1 1 0 0 0 1.6-.87Z" fill="currentColor"/>',
  next:'<path d="M19 5v14M4.7 5.7a1 1 0 0 1 1.6-.87l9.3 6.37a1 1 0 0 1 0 1.6l-9.3 6.37a1 1 0 0 1-1.6-.87Z" fill="currentColor"/>',
  play:'<path fill="currentColor" stroke="none" d="M6 4.65c0-1.28 1.43-2.03 2.5-1.38l12 7.37a1.6 1.6 0 0 1 0 2.72l-12 7.37c-1.07.65-2.5-.1-2.5-1.38Z"/>',
  pause:'<path d="M6 4h4v16H6zM14 4h4v16h-4z" fill="currentColor" stroke="none"/>',
  repeat:'<path d="m16 2 3 3-3 3M3 12V9a4 4 0 0 1 4-4h12M8 22l-3-3 3-3M21 12v3a4 4 0 0 1-4 4H5"/>',
  metronome:'<path d="M10 3h4l1.3 4M17.7 13l2.3 8H4L10 3zm2.2 13L20 5M8 17h8"/>',
  zoomOut:'<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16.2 16.2 4.9 4.9M7.7 10.5h5.6"/>',
  zoomIn:'<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16.2 16.2 4.9 4.9M7.7 10.5h5.6m-2.8-2.8v5.6"/>',
  pulse:'<path d="M2 12h5l3-9 4 18 3-9h5"/>',
  meter:'<path d="M9 18V5l11-2v13M9 9l11-2"/><ellipse cx="6" cy="18" rx="3" ry="2.6"/><ellipse cx="17" cy="16" rx="3" ry="2.6"/>',
  bars:'<path d="M3 5v14M21 5v14M3 12h18M7 8v8M12 6v12M17 8v8"/>',
  check:'<path d="m5 12 4.3 4.5L19.5 6.4"/>',
  filter:'<path d="M3 6h18M6 12h12m-9 6h6"/>',
  tune:'<path d="M3 7h3m4 0h11M3 17h11m4 0h3"/><circle cx="8" cy="7" r="2.3"/><circle cx="16" cy="17" r="2.3"/>',
  chev:'<path d="m6 9 6 6 6-6"/>',back:'<path d="m15 6-6 6 6 6"/>',forward:'<path d="m9 6 6 6-6 6"/>',
  edit:'<path d="m16 4 4 4M4 20l5-1L21 7a2.9 2.9 0 0 0-4-4L5 15z"/>',
  lock:'<rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>',
  keyboard:'<rect x="2" y="5" width="20" height="14" rx="2"/><path d="M6 9h.02M10 9h.02M14 9h.02M18 9h.02M6 12h.02M10 12h.02M14 12h.02M18 12h.02M8 15h8"/>',
  x:'<path d="m6 6 12 12M18 6 6 18"/>',
  file:'<path d="M5 3h9l5 5v13H5zM14 3v6h5M8 13h8m-8 4h5"/>'
};
function icon(key){return '<svg viewBox="0 0 24 24" class="ic" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">'+paths[key]+'</svg>'}
function icons(root=document){root.querySelectorAll('[data-i]').forEach(i=>i.outerHTML=icon(i.dataset.i))}
icons();
const clamp=(v,a,b)=>Math.max(a,Math.min(b,v)),pad=n=>String(n).padStart(2,'0');
function time(t,d=3) {
  const k=10**d,x=Math.round(Math.max(0,t)*k);
  return pad(Math.floor(x/(60*k)))+':'+pad(Math.floor(x/k)%60)+(d?'.'+String(x%k).padStart(d,'0'):'');
}
function parseTime(str){
  const a=str.trim().split(':');
  if(a.length>2||a.some(v=>!/^\d+(?:\.\d+)?$/.test(v)))return NaN;
  return a.reduce((s,n)=>s*60+Number(n),0);
}
const hue=n=>n>=80?'#13835b':n>=60?'#b16a0a':'#b00018';
function safeText(v){const a=document.createElement('span');a.textContent=v;return a.innerHTML}
let notifyTimer;
function tell(v){$('toast').textContent=v;$('toast').hidden=false;clearTimeout(notifyTimer);notifyTimer=setTimeout(()=>$('toast').hidden=true,4200)}
function canvas(c){
  const {width:w,height:h}=c.getBoundingClientRect(),scale=Math.max(2,window.devicePixelRatio||1);
  if(!w||!h)return {};
  c.width=Math.round(w*scale);c.height=Math.round(h*scale);
  const g=c.getContext('2d');g.scale(scale,scale);return {g,w,h};
}
function peaksFor(track){
  const ch=track.channels,n=ch[0].length,step=Math.max(16,Math.ceil(n/500000)),peaks=new Float32Array(Math.ceil(n/step));
  let max=0;
  for(let c=0;c<ch.length;c++)for(let i=0,k=0;i<n;i+=step,k++){
    let v=peaks[k];
    for(let j=i,stop=Math.min(n,i+step);j<stop;j++)v=Math.max(v,Math.abs(ch[c][j]));
    peaks[k]=v;if(v>max)max=v;
  }
  if(max>0)for(let i=0;i<peaks.length;i++)peaks[i]/=max;
  return peaks;
}
function paintAudio(g,w,y,h,peaks,start,end,color,mode='main'){
  const n=peaks.length,step=mode==='mini'?2.15:mode==='trim'?1.6:1.32;
  const num=Math.max(1,Math.floor(w/step)),width=w/num,scale=(end-start)*n/num;
  const origin=start*n,mid=y+h*.5;
  g.fillStyle=color;
  for(let i=0;i<num;i++){
    let mx=0,sum=0;
    const a=Math.floor(origin+i*scale),b=Math.min(n,Math.max(a+1,Math.floor(origin+(i+1)*scale)));
    for(let j=a;j<b;j++){const v=peaks[j]||0;mx=Math.max(mx,v);sum+=v*v}
    const power=.72*mx+.28*Math.sqrt(sum/Math.max(1,b-a));
    const height=Math.max(1,h*.98*Math.pow(power,.84));
    g.fillRect(i*width,mid-height/2,width*(mode==='mini'?.68:.86),height);
  }
}
function drawWave(){
  const {g,w,h}=canvas($('wave'));if(!g||!S.track)return;
  const {view,span,bars,track}=S;
  const px=t=>(t-view)*w/span,top=29,bot=h-28;
  const dark=matchMedia('(max-width:540px)').matches;
  const minspace=dark?31:26,skip=Math.max(1,Math.ceil(minspace*bars.length*span/(w*S.duration)));
  const line=(x,a,b,c)=>{g.fillStyle=c;g.fillRect(Math.round(x),a,.8,b-a)};
  g.font='bold 12px "Courier New", monospace';g.textAlign='left';let last=-70;
  for(let j=0;j<bars.length;j++){
    const b=bars[j],x=px(b.start),width=w*b.length/span;
    if(x>w||x+width<0)continue;
    if(j%skip===0&&x>=-1&&x-last>=minspace-2&&x<w-11){
      g.fillStyle='#242424';g.fillText(j+1,Math.max(0,x+2),18);last=x;
      line(x,top-4,bot,'#b2b2b2');
    }else if(width>=13)line(x,top,bot,'#dfdfdf');
    const beats=Mapper.meterBeats(b.meter);
    if(b.hold){
      const right=px(Mapper.beatAt(b,b.hold.beat+1));
      g.fillStyle='#fff1cb';g.fillRect(right-b.hold.extra*w/span,top,b.hold.extra*w/span,bot-top);
    }
    if(width/beats>7)for(let k=1;k<beats;k++){
      const a=px(Mapper.beatAt(b,k));
      line(a,top,top+4,'#b2b2b2');
      if(width/beats>22)line(a,top+5,bot,'#e9e9e9');
    }
  }
  line(w-1,top,bot,'#b8b8b8');
  g.fillStyle='#9494c2';g.fillRect(0,(top+bot)/2,w,1);
  const fill=g.createLinearGradient(0,top,0,bot);
  fill.addColorStop(0,'#4242a2');fill.addColorStop(.46,'#232388');fill.addColorStop(.51,'#24247f');fill.addColorStop(1,'#4646b5');
  paintAudio(g,w,top+2,bot-top-4,track.peaks,(S.start+view)/track.duration,(S.start+view+span)/track.duration,fill);
  const delta=[.05,.1,.2,.5,1,2,5,10,15,20,30,60,90,120,300,600].find(t=>t*w/span>(dark?58:83))||900;
  g.font='12px "Courier New", monospace';g.fillStyle='#404040';
  for(let i=Math.ceil(view/delta);i*delta<=view+span+.0001;i++){
    const x=px(i*delta);if(x>w-40)break;
    g.fillText(time(i*delta,delta<1?2:0),Math.max(x,0),h-9);
  }
  $('scroll').hidden=span>=S.duration-.001;
  $('scroll').value=10000*view/Math.max(.001,S.duration-span);
  cursor();
}
function cursor(){
  const p=(S.pos-S.view)/S.span;
  $('cursor').hidden=p<-.0001||p>1.0001;
  $('cursor').style.left=clamp(p,0,1)*100+'%';
  $('now').textContent=time(S.pos);
  $('surface').setAttribute('aria-valuenow',S.pos.toFixed(3));
  $('surface').setAttribute('aria-valuetext',time(S.pos));
}
function trackInfo(){
  const t=S.track;
  $('title').textContent=t.name;$('title').title=t.name;
  $('demoTag').hidden=!t.demo;
  $('meta').innerHTML=[t.format,+(t.sr/1000).toFixed(3)+' kHz',t.channelCount===1?'Mono':t.channelCount===2?'Stereo':t.channelCount+' channels',time(S.duration,0)].join('<b></b>');
  $('total').textContent=time(S.duration);$('surface').setAttribute('aria-valuemax',S.duration);
}
function stats(){
  const bars=S.bars,avg=Project.average(bars),tempos=bars.map(Project.tempo);
  const val=tempos.reduce((s,t)=>s+t,0)/bars.length;
  $('bpm').textContent=val.toFixed(1);
  $('halfMode').hidden=!S.settings.halfTime;
  $('key').textContent=S.key||'Unclear';
  $('keyStat').title=S.key?'Estimated major or minor key of the selected audio':'Too little consistent pitch information to guess the key';
  $('count').textContent=bars.length;
  $('sign').textContent=new Set(bars.map(b=>b.meter)).size===1?bars[0].meter:'Mixed';
  $('score').textContent=Math.round(avg)+'%';
  $('score').title='Mean confidence '+avg.toFixed(2)+'%';
  $('gauge').style.setProperty('--pct',avg+'%');$('gauge').style.setProperty('--tone',hue(avg));
  $('gauge').innerHTML=icon(avg>=80?'check':'info');
  const low=Math.min(...tempos),high=Math.max(...tempos),scale=Math.max(2,high-low);
  if(tempos.length===1)tempos.push(tempos[0]);
  const pts=tempos.map((v,i)=>(2+98*i/(tempos.length-1)).toFixed(1)+' '+(20-((v-(high+low)/2)/scale)*28).toFixed(1)).join(' L');
  $('trend').innerHTML='<defs><linearGradient id="shade" x1="0" x2="0" y1="0" y2="1"><stop stop-color="#29297d" stop-opacity=".23"/><stop offset="1" stop-color="#29297d" stop-opacity="0"/></linearGradient></defs><path d="M'+pts+' L100 40 L2 40Z" fill="url(#shade)"/><path d="M'+pts+'" stroke="#29297d" fill="none" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>';
  const n=bars.filter(b=>b.confidence<80).length;
  $('filter').options[1].textContent='Review ('+n+')';
  $('filter').options[2].textContent='High ('+(bars.length-n)+')';
  const notice=S.context?.weak?'Too few clear beats to estimate a reliable map. Set a tempo in Map settings or choose a longer passage.':avg<48?'The pulse is unclear. Listen with the metronome and check the tempo and meter before exporting.':'';
  const holds=bars.flatMap((b,i)=>b.hold?[i+1]:[]);
  const message=holds.length?(holds.length===1?'Possible hold in measure '+holds[0]+'.':
    holds.length+' possible holds, starting in measure '+holds[0]+'.')+' Yellow shading marks the extra time. Use Review to check the timing.':'';
  $('notice').textContent=[notice,message].filter(Boolean).join(' ');$('notice').hidden=!notice&&!message;
}
function idAt(t){
  let i=0,k=S.bars.length;
  while(i<k){const j=(i+k)>>1;if(S.bars[j].start<=t+.00001)i=j+1;else k=j}
  return i-1;
}
const pageSize=12;
function rows(){
  const all=S.bars.map((_,i)=>i).filter(i=>S.filter==='all'||(S.bars[i].confidence<80)===(S.filter==='low'));
  const pages=Math.max(1,Math.ceil(all.length/pageSize));
  S.page=clamp(S.page,0,pages-1);
  const start=S.page*pageSize,ids=all.slice(start,start+pageSize),j=idAt(S.pos);
  $('rows').innerHTML=ids.map(i=>{
    const b=S.bars[i],p=b.confidence;
    return '<tr data-index="'+i+'" class="'+(j===i?'selected':'')+'">'+
      '<td class="playcell"><div><button class="flat icon audition" title="Audition measure '+(i+1)+'" aria-label="Play measure '+(i+1)+'">'+icon(S.playing&&j===i?'pause':'play')+'</button>'+pad(i+1)+'</div></td>'+
      '<td class="snippet"><canvas aria-hidden="true"></canvas></td>'+
      '<td class="mono">'+time(b.start)+'</td><td>'+Project.tempo(b).toFixed(2)+
      (b.hold?'<small class="hold-note" title="Beat '+(b.hold.beat+1)+' lasts '+b.hold.extra.toFixed(3)+' seconds longer">Hold +'+b.hold.extra.toFixed(2)+'s</small>':'')+
      '</td><td class="signature">'+b.meter+'</td>'+
      '<td><div class="confidence" style="--hue:'+hue(p)+'"><span class="rail"><b style="width:'+p+'%"></b></span>'+p+'%</div></td>'+
      '<td><button class="flat icon edit" title="Edit measure '+(i+1)+'" aria-label="Edit measure '+(i+1)+'">'+icon('edit')+'</button></td></tr>';
  }).join('');
  $('empty').hidden=!!ids.length;$('empty').textContent=S.filter==='low'?'Every measure has at least 80% confidence.':'No measures have reached 80% confidence.';
  $('page').textContent=(S.page+1)+' / '+pages;
  $('pageprev').disabled=S.page===0;$('pagenext').disabled=S.page>=pages-1;
  $('showing').textContent=(ids.length?start+1+'–'+(start+ids.length)+' of ':'')+all.length+' measure'+(all.length===1?'':'s');
  miniatures();
}
function miniatures(){
  for(const tr of $('rows').children){
    const {g,w,h}=canvas(tr.querySelector('canvas'));if(!g)continue;
    const b=S.bars[+tr.dataset.index];
    paintAudio(g,w,0,h,S.track.peaks,(S.start+b.start)/S.track.duration,(S.start+Math.min(S.duration,b.start+b.length))/S.track.duration,tr.classList.contains('selected')?'#0000b5':'#8484a7','mini');
  }
}
function highlight(){
  const j=idAt(S.pos);
  for(const tr of $('rows').children){
    const active=j===+tr.dataset.index;
    tr.classList.toggle('selected',active);
    const btn=tr.querySelector('.audition');
    btn.innerHTML=icon(active&&S.playing?'pause':'play');
    btn.setAttribute('aria-label',(active&&S.playing?'Pause':'Play')+' measure '+(+tr.dataset.index+1));
  }
  miniatures();
}
