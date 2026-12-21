/* A self-contained REAPER bundle. ZIP uses STORE so PCM can be written one
 * chunk at a time without a second song-sized compression buffer. */
var Project=(()=>{
  const enc=new TextEncoder(), num=t=>t.toFixed(12), q=Mapper.quarters;
  // A hold extends one pulse. The other beats retain their played tempo.
  const tempo=b=>60*q(b.meter)/(b.length-(b.hold?.extra||0));
  const average=bars=>bars.reduce((s,b)=>s+b.confidence,0)/bars.length;
  const safe=name=>{
    let f=name.normalize('NFC').replace(/[\u0000-\u001f<>:"/\\|?*\x60]/g,'_').replace(/^[. ]+|[. ]+$/g,'');
    if(/^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(f))f='Track '+f;
    return Array.from(f).slice(0,72).join('')||'Audio';
  };
  function layout(bars) {
    const first=bars[0],length=first.length-(first.hold?.extra||0);
    const lead=first.start>1e-7?Math.ceil(first.start/length-1e-9):0;
    return {lead,position:Math.max(0,lead*length-first.start)};
  }
  function rpp(track,bars,frames) {
    const base=safe(track.name),first=bars[0],{lead,position}=layout(bars);
    const length=frames/track.sr;
    const point=(t,bpm,meter)=>{
      // Only downbeats carry a time signature. A plain square tempo
      // point changes speed inside a measure without starting a new one.
      const pt='    PT '+num(t)+' '+num(bpm)+' 1';
      if(!meter)return pt;
      const [n,d]=meter.split('/').map(Number);
      return pt+' '+(65536*d+n)+' 0 1';
    };
    const lines=[
      '<REAPER_PROJECT 0.1 "7.0" '+Math.floor(Date.now()/1000),
      '  RIPPLE 0','  AUTOXFADE 1','  PROJOFFS 0 0 0','  GRID 3199 8 1 8 1 0 0 0',
      '  TIMEMODE 1 5 -1 30 0 0 -1','  CURSOR '+num(position),'  ZOOM '+num(Math.max(.4,Math.min(135,1130/(position+length))))+' 0 0',
      '  TIMELOCKMODE 1','  TEMPOENVLOCKMODE 0','  SAMPLERATE '+track.sr+' 1 0',
      '  TEMPO '+num(tempo(first))+' '+first.meter.replace('/',' '),
      '  PLAYRATE 1 0 0.25 4','  MASTERHWOUT 0 0 1 0 0 0 0 -1','  MASTER_VOLUME 1 0 -1 -1 1'
    ];
    for(let i=0;i<bars.length;i++){
      const b=bars[i];
      const note=b.hold?' - Hold +'+b.hold.extra.toFixed(3)+' s':b.restart?' - Return':'';
      lines.push('  MARKER '+(i+1)+' '+num(position+b.start)+' "M'+String(i+1).padStart(2,'0')+' - '+b.confidence+'% confidence'+note+'" 0 0 1');
    }
    lines.push('  <TEMPOENVEX','    ACT 1 -1','    VIS 1 0 1','    LANEHEIGHT 0 0','    ARM 0','    DEFSHAPE 1 -1 -1');
    if(lead)lines.push(point(0,tempo(first),first.meter));
    for(const b of bars){
      const n=Mapper.meterBeats(b.meter);
      let previous=0;
      for(let k=0;k<n;k++){
        const t=Mapper.beatAt(b,k),span=Mapper.beatAt(b,k+1)-t;
        if(!k||Math.abs(span-previous)>1e-9){
          lines.push(point(position+t,60*q(b.meter)/n/span,k===0?b.meter:null));
        }
        previous=span;
      }
    }
    lines.push('  >','  <TRACK','    NAME "'+base+'"','    BEAT 0','    MAINSEND 1 0','    <ITEM',
      '      POSITION '+num(position),'      LENGTH '+num(length),'      BEAT 0','      LOOP 0',
      '      FADEIN 1 0 0 1 0 0 0','      FADEOUT 1 0 0 1 0 0 0','      MUTE 0 0','      SEL 0',
      '      NAME "'+base+'.wav"','      VOLPAN 1 0 1 -1','      SOFFS 0','      PLAYRATE 1 1 0 -1 0 0.0025',
      '      <SOURCE WAVE','        FILE "'+base+'.wav"','      >','    >','  >',
      '  <TRACK','    NAME "MIDI"','    BEAT 1','    MAINSEND 1 0','  >','>','');
    return lines.join('\r\n');
  }
  const crcTable=Uint32Array.from({length:256},(_,c)=>{
    for(let i=0;i<8;i++)c=c&1?0xedb88320^(c>>>1):c>>>1;
    return c;
  });
  function crc32(c,buf){
    for(let i=0;i<buf.length;i++)c=crcTable[(c^buf[i])&255]^(c>>>8);
    return c;
  }
  function writer(len){
    const arr=new Uint8Array(len),view=new DataView(arr.buffer);
    const u16=(a,x)=>view.setUint16(a,x,true),u32=(a,x)=>view.setUint32(a,x,true);
    return {arr,u16,u32,str:(a,s)=>arr.set(enc.encode(s),a)};
  }
  function waveHeader(n,sr,frames){
    const l=frames*n*3,{arr,str,u16,u32}=writer(44);
    str(0,'RIFF');u32(4,l+36+(l&1));str(8,'WAVEfmt ');u32(16,16);u16(20,1);u16(22,n);
    u32(24,sr);u32(28,sr*3*n);u16(32,3*n);u16(34,24);str(36,'data');u32(40,l);
    return arr;
  }
  function zip(entries) {
    const pieces=[],dir=[],dt=new Date(),day=((dt.getFullYear()-1980)<<9)|((dt.getMonth()+1)<<5)|dt.getDate();
    const time=(dt.getHours()<<11)|(dt.getMinutes()<<5)|(dt.getSeconds()>>1);
    let offset=0,dirsize=0;
    for(const e of entries){
      const name=enc.encode(e.name),size=e.blob.size;
      const a=writer(30+name.length);a.u32(0,0x04034b50);a.u16(4,20);a.u16(6,2048);a.u16(10,time);a.u16(12,day);
      a.u32(14,e.crc);a.u32(18,size);a.u32(22,size);a.u16(26,name.length);a.arr.set(name,30);
      const b=writer(46+name.length);
      b.u32(0,0x02014b50);b.u16(4,20);b.arr.set(a.arr.subarray(4,30),6);b.u32(42,offset);b.arr.set(name,46);
      pieces.push(a.arr,e.blob);dir.push(b.arr);offset+=size+a.arr.length;dirsize+=b.arr.length;
    }
    const end=writer(22);end.u32(0,0x06054b50);end.u16(8,entries.length);end.u16(10,entries.length);
    end.u32(12,dirsize);end.u32(16,offset);
    return new Blob([...pieces,...dir,end.arr],{type:'application/zip'});
  }
  async function bundle(track,bars,start,end,progress=()=>{}){
    const base=safe(track.name),ch=track.channels,n=ch.length,a=Math.round(start*track.sr),b=Math.min(Math.round(end*track.sr),ch[0].length);
    if(!(b>a)||!bars.length||bars.some(p=>!Number.isFinite(p.length)||p.length<=0))throw Error('Invalid audio selection or measure map.');
    const head=waveHeader(n,track.sr,b-a);
    let crc=crc32(-1,head);
    const chunks=[head],block=131072;
    for(let k=a;k<b;k+=block){
      const stop=Math.min(k+block,b),buf=new Uint8Array((stop-k)*3*n);
      let at=0;
      for(let j=k;j<stop;j++)for(let c=0;c<n;c++){
        const v=Math.max(-8388608,Math.min(8388607,Math.round(ch[c][j]*8388608)));
        buf[at++]=v;buf[at++]=v>>8;buf[at++]=v>>16;
      }
      crc=crc32(crc,buf);chunks.push(new Blob([buf]));
      if(((k-a)/block)%6===0){progress((stop-a)/(b-a));await new Promise(f=>setTimeout(f,1))}
    }
    if(((b-a)*n)&1){const pad=new Uint8Array(1);crc=crc32(crc,pad);chunks.push(pad)}
    const bytes=enc.encode(rpp(track,bars,b-a));
    progress(1);
    return zip([{name:base+'.RPP',blob:new Blob([bytes]),crc:~crc32(-1,bytes)},
      {name:base+'.wav',blob:new Blob(chunks),crc:~crc}]);
  }
  return {bundle,rpp,safe,layout,average,tempo};
})();
