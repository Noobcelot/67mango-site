/* Beatmaxer • All time values are seconds relative to the current selection.
 * The whole factory is worker-safe. Only a band-limited mono proxy goes through
 * analysis. Original decoded channels are used for auditioning and export. */
function makeAnalyzer() {
  const fps=200, clamp=(v,a=0,b=1)=>Math.min(b,Math.max(a,v));
  const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:0;
  function quant(a,p=.5){
    if(!a.length) return 0;
    const s=Array.from(a).sort((a,b)=>a-b);
    return s[Math.floor((s.length-1)*p)];
  }
  function activity(channels,sr) {
    const length=channels[0].length, step=Math.ceil(sr*.005), env=new Float32Array(Math.ceil(length/step));
    let top=0;
    for(const ch of channels){
      for(let i=0,j=0;i<length;i+=step,j++){
        let sum=0; const end=Math.min(i+step,length);
        for(let u=i;u<end;u++) sum+=ch[u]*ch[u];
        const rms=Math.sqrt(sum/(end-i));
        if(rms>env[j])env[j]=rms;
        if(rms>top)top=rms;
      }
    }
    const threshold=Math.max(1e-6,top*.0032);
    let i=0,j=env.length-1;
    while(i<=j && env[i]<threshold)i++;
    while(j>i && env[j]<threshold)j--;
    if(i>j)return {silent:true,start:0,end:length/sr};
    return {start:i*step/sr>.014?i*step/sr:0,end:(length-(j+1)*step)/sr>.12?Math.min(length/sr,(j+2)*step/sr):length/sr,silent:false};
  }
  function proxy(channels,sr,start,end) {
    const a=Math.round(start*sr),b=Math.min(channels[0].length,Math.round(end*sr));
    const n=Math.max(1,Math.round(sr/11025)), y=new Float32Array(Math.ceil((b-a)/n));
    let peak=0,chanPeak=0;
    for(let t=a,k=0;t<b;t+=n,k++){
      let s=0;const stop=Math.min(t+n,b);
      for(let c=0;c<channels.length;c++){
        let z=0;
        for(let j=t;j<stop;j++)z+=channels[c][j];
        if(c===0)chanPeak=Math.max(chanPeak,Math.abs(z));
        s+=z;
      }
      y[k]=s/channels.length; peak=Math.max(peak,Math.abs(y[k]));
    }
    if(peak<chanPeak*.05 && channels.length>1)return proxy([channels[0]],sr,start,end);
    for(let i=0;i<y.length;i++)y[i]/=peak||1;
    return {x:y,sr:sr/n,duration:(b-a)/sr};
  }
  function box(x,r) {
    const a=new Float32Array(x.length);let s=0;
    for(let i=-r;i<x.length;i++){
      if(i+r<x.length)s+=x[i+r];if(i>r)s-=x[i-r-1];
      if(i>=0)a[i]=s/(2*r+1);
    }
    return a;
  }
  // Reuse a Hann-windowed FFT for the short onset frames and the longer
  // pitch frames. The returned buffer is valid until the next call.
  function spectrum(n){
    const bits=Math.log2(n);
    const rev=new Uint16Array(n),win=new Float32Array(n),cs=new Float32Array(n),sn=new Float32Array(n);
    const re=new Float32Array(n),im=new Float32Array(n),out=new Float64Array(n/2);
    for(let i=0;i<n;i++){
      let p=0;for(let b=0;b<bits;b++)p=2*p+((i>>b)&1);
      rev[i]=p;cs[i]=Math.cos(2*Math.PI*i/n);sn[i]=-Math.sin(2*Math.PI*i/n);win[i]=.5-.5*cs[i];
    }
    return (x,start)=>{
      for(let j=0;j<n;j++){let q=start+j;re[rev[j]]=q<0||q>=x.length?0:x[q]*win[j];im[j]=0}
      for(let sz=2;sz<=n;sz*=2){
        const h=sz>>1,skip=n/sz;
        for(let a=0;a<n;a+=sz)for(let i=a,k=0;i<a+h;i++,k+=skip){
          const j=i+h,u=cs[k]*re[j]-sn[k]*im[j],v=cs[k]*im[j]+sn[k]*re[j];
          re[j]=re[i]-u;im[j]=im[i]-v;re[i]+=u;im[i]+=v;
        }
      }
      for(let k=1;k<n/2;k++)out[k]=Math.sqrt(re[k]*re[k]+im[k]*im[k]);
      return out;
    };
  }
  // Estimate a single major/minor key for this selection. Sample across the
  // entire recording while bounding the work for long live sets.
  function guessKey({x,sr,duration},progress=()=>{}){
    if(duration<.48)return null;
    const n=2**clamp(Math.ceil(Math.log2(.285*sr)),11,13),fft=spectrum(n);
    const count=clamp(Math.round(duration*6),4,480),bin=sr/n;
    const lo=Math.max(3,Math.ceil(48/bin)),hi=Math.min(n/2-4,Math.floor(1900/bin));
    const frames=[];
    let top=0,cos=0,sin=0,mass=0;
    for(let i=0;i<count;i++){
      if((i&31)===0)progress(i/count);
      const t=(i+.5)/count,bins=fft(x,Math.round(t*x.length)-n/2);
      let power=0,peak=0;
      for(let k=lo;k<=hi;k++){power+=bins[k]**2;peak=Math.max(peak,bins[k])}
      // Broadband hits and very quiet frames provide little pitch evidence.
      if(peak<1e-6||peak*peak<.035*power)continue;
      const notes=[];
      let total=0;
      for(let k=lo;k<=hi;k++){
        const v=bins[k];
        if(v<.075*peak||v<=bins[k-1]||v<bins[k+1])continue;
        const floor=(bins[k-3]+bins[k-2]+bins[k+2]+bins[k+3])/4;
        if(floor>.55*v)continue;
        // Log-parabolic interpolation resolves pitches between FFT bins.
        const l=Math.log((bins[k-1]+1e-12)/v),r=Math.log((bins[k+1]+1e-12)/v);
        const freq=(k+clamp(.5*(l-r)/(l+r||-1),-.5,.5))*bin;
        const midi=69+12*Math.log2(freq/440);
        let weight=(v/peak)**.75*(1-floor/v)**2;
        // Discount overtones when a stronger fundamental is present.
        for(const lower of notes){
          const ratio=freq/lower.freq,h=Math.round(ratio);
          if(h>=2&&h<=6&&Math.abs(ratio-h)<.014*h&&lower.v>v*.75){
            weight*=.22;break;
          }
        }
        notes.push({midi,weight,v,freq});total+=weight;
      }
      if(!total)continue;
      const level=peak*Math.min(1,peak*peak/power*7);
      top=Math.max(top,level);
      frames.push({notes,level,total,t});
      for(const note of notes){
        const a=2*Math.PI*note.midi,w=note.weight*level/total;
        cos+=w*Math.cos(a);sin+=w*Math.sin(a);mass+=w;
      }
    }
    // A shared offset corrects small deviations from concert pitch. Avoid
    // assigning a key when pitches do not cluster around any tuning.
    if(frames.length<3||Math.hypot(cos,sin)<.29*mass)return null;
    const tuning=Math.atan2(sin,cos)/(2*Math.PI);
    const chroma=new Float64Array(12),roots=new Float64Array(12),opening=new Float64Array(12);
    let energy=0,openingEnergy=0;
    for(const {notes,level,total,t} of frames){
      if(level<.035*top)continue;
      const gain=Math.sqrt(level/top)/total;
      for(const note of notes){
        const pitch=note.midi-tuning,key=Math.round(pitch),pc=key%12;
        const w=gain*note.weight*Math.exp(-5*(pitch-key)**2);
        chroma[pc]+=w;energy+=w;
        if(note.freq<210)roots[pc]+=w*(t<.1||t>.9?2:1);
        if(t-frames[0].t<Math.min(.16,2.5/duration)){
          opening[pc]+=w;openingEnergy+=w;
        }
      }
    }
    // A single resonant drum or drone can dominate several weaker
    // partials. That is insufficient evidence for a major or minor key.
    if(!energy||Math.max(...chroma)>.55*energy||chroma.filter(v=>v>.036*energy).length<3)return null;
    const avg=energy/12,spread=Math.sqrt(chroma.reduce((s,v)=>s+(v-avg)**2,0));
    if(spread<.092*energy)return null;
    // Tonic, fifth and third carry more weight than other scale tones.
    // Compare normalized profiles in all 12 transpositions for each mode.
    const profiles=[
      [1,0,.48,.04,.68,.59,.02,.82,.06,.45,.12,.36],
      [1,.04,.45,.72,.04,.60,.03,.82,.50,.08,.48,.19]
    ];
    const labels=[
      ['C','D♭','D','E♭','E','F','F♯','G','A♭','A','B♭','B'],
      ['C','C♯','D','E♭','E','F','F♯','G','G♯','A','B♭','B']
    ];
    let best=0,result=null;
    for(let mode=0;mode<2;mode++){
      const profile=profiles[mode],a=mean(profile);
      const norm=Math.sqrt(profile.reduce((s,v)=>s+(v-a)**2,0))*spread;
      for(let root=0;root<12;root++){
        let match=0;
        for(let j=0;j<12;j++)match+=(profile[j]-a)*(chroma[(root+j)%12]-avg);
        // Relative major and minor share their scale. Give some weight
        // to a tonic triad heard at the start, without requiring one.
        const third=(root+(mode?3:4))%12,fifth=(root+7)%12;
        const intro=Math.min(opening[root],opening[third],opening[fifth])>.04*openingEnergy?
          Math.cbrt(opening[root]*opening[third]*opening[fifth])/openingEnergy:0;
        const score=match/norm+.38*roots[root]/energy+.62*intro;
        if(score>best){
          best=score;result=labels[mode][root]+(mode?' minor':' major');
        }
      }
    }
    return best>.55?result:null;
  }
  function transients(x,sr,duration,report){
    const n=256,half=n/2,len=Math.ceil(duration*fps),fft=spectrum(n);
    const prev=new Float32Array(half),mag=new Float32Array(half);
    const flux=new Float32Array(len),low=new Float32Array(len),level=new Float32Array(len);
    for(let t=0;t<len;t++){
      if((t&4095)===0)report(.05+.48*t/len);
      const bins=fft(x,Math.round(t*sr/fps)-half);
      let f=0,l=0,h=0,power=0;
      for(let k=1;k<half-1;k++){
        const m=bins[k];
        mag[k]=Math.log1p(m*3);
        const d=Math.max(0,mag[k]-Math.max(prev[k],.78*prev[k-1],.78*prev[k+1]));
        if(k<=4){l+=d;power+=m*m}
        else if(k<=32)f+=d;else h+=d;
      }
      prev.set(mag);
      low[t]=l;level[t]=Math.sqrt(power);flux[t]=l*2.8+f*.75+h*.34;
    }
    const bg=box(flux,14),smooth=box(flux,1);
    for(let i=0;i<len;i++)flux[i]=Math.max(0,smooth[i]-.83*bg[i]);
    const floor=box(flux,150);
    let max=0;for(let v of flux)max=Math.max(max,v);
    const raw=[];
    for(let i=0;i<len;i++){
      const v=flux[i];
      if(v<.002*max || v<=0 || v<floor[i]*1.32)continue;
      let hit=true;
      for(let j=Math.max(0,i-7);j<=Math.min(len-1,i+7);j++)if(flux[j]>v||(j<i&&flux[j]===v)){hit=false;break}
      if(!hit)continue;
      let bass=0,amp=0,attack=0;
      for(let j=Math.max(0,i-1);j<Math.min(len,i+15);j++){
        bass=Math.max(bass,level[j]);if(j<=i+3)attack=Math.max(attack,low[j]);
        if(j<i+6)amp+=flux[j];
      }
      // STFT flux peaks slightly before the physical attack. Refine sharp edges
      // on a 1 ms envelope, with robust fallback for a sustained background.
      let ms=i*5,ratio=0,pos=ms+4,high=0,base=0;
      for(let m=ms-12;m<=ms+16;m++){
        let v=0;
        for(let k=Math.max(0,Math.round(sr*m/1000));k<Math.min(x.length,Math.round(sr*(m+1)/1000));k++)v+=x[k]*x[k];
        if(m<ms-3)base+=v/9;
        high=Math.max(high,v);
        const r=v/(base+.00001);
        if(ratio<5 && r>=5 && m>=ms-3){pos=m;ratio=r}
      }
      if(high<base*4||ratio<5)pos=ms+4;
      raw.push({t:Math.max(0,pos/1000),u:(v+.12*amp)/Math.pow(floor[i]+max*.014+1e-7,.48),v,b:bass,attack});
    }
    const ref=quant(raw.map(e=>e.u),.87)||1,refB=quant(raw.map(e=>e.b),.90)||1,refA=quant(raw.map(e=>e.attack),.9)||1;
    const peaks=[],odf=new Float32Array(len);
    for(const e of raw){
      const s=clamp(e.u/ref,0,1.15);
      if(s<.075)continue;
      const b=clamp(e.b/refB)*.67+clamp(e.attack/refA)*.33;
      const w=.77*s+.23*b*Math.min(1,s*2);
      peaks.push({time:e.t,weight:w,bass:b,level:e.v});
      const c=Math.round(e.t*fps);
      for(let i=Math.max(0,c-8);i<Math.min(len,c+9);i++)odf[i]=Math.max(odf[i],w*Math.exp(-.5*((i-c)/2.65)**2));
    }
    return {peaks,odf};
  }
  // A windowed, normalized onset autocorrelation gives tempo candidates.
  // The best path can move between tempi but has a penalty for octave flips.
  function periodPath(odf,hint,report,reference=null){
    const size=odf.length,step=400,search=hint?[Math.max(35,Math.floor(12000/hint/1.26)),Math.min(330,Math.ceil(12000/hint*1.30))]:[55,240];
    const [lo,hi]=search,seq=[],back=[];
    const count=Math.max(1,Math.ceil(size/step));
    let before=new Float64Array(hi+1);
    for(let w=0;w<count;w++){
      const mid=w*step+step/2,a=Math.max(0,mid-730),b=Math.min(size,mid+730);
      const c=new Float32Array(hi*3+1);let sum=0;
      for(let j=a;j<b;j++) sum+=odf[j]*odf[j];
      for(let lag=20;lag<=hi*3;lag++){
        let dot=0;
        for(let j=a;j<b-lag;j++)dot+=odf[j]*odf[j+lag];
        c[lag]=dot/(sum+1e-8)*Math.min(1.45,(b-a)/Math.max(1,b-a-lag));
      }
      // At a quiet entrance, half-time and double-time may sound equally
      // plausible. Use the full-recording estimate as a soft tie-breaker.
      const guide=reference?.(mid);
      const row=new Float32Array(hi+1),link=new Int16Array(hi+1),out=new Float64Array(hi+1);
      for(let p=lo;p<=hi;p++){
        let bpm=12000/p;
        const prior=hint?1.6*Math.abs(Math.log(bpm/hint)):.145*Math.log(bpm/113)**2;
        row[p]=c[p]+.33*c[2*p]+.19*c[3*p]-.51*Math.max(0,c[Math.round(p/2)]-.64*c[p])*clamp((p-88)/31)-prior;
        let high=-1e9,idx=p;
        for(let k=lo;k<=hi;k++){
          const d=Math.abs(p-k)/Math.max(p,k),v=before[k]-Math.min(1.3,6.3*d*d+.53*d);
          if(v>high){high=v;idx=k}
        }
        out[p]=row[p]+high-(guide?Math.min(.28,.6*Math.log(p/guide)**2):0);link[p]=idx;
      }
      before=out;seq.push(row);back.push(link);
      if((w&15)===0)report(.54+.19*w/count);
    }
    let p=lo;
    for(let i=lo+1;i<=hi;i++)if(before[i]>before[p])p=i;
    const periods=[],evidence=[];
    for(let w=count-1;w>=0;w--){
      const c=seq[w],v=c[p],l=c[p-1]??v,r=c[p+1]??v;
      const delta=v>l&&v>r ? .5*(r-l)/(2*v-l-r):0;
      periods[w]=p+delta;evidence[w]=clamp(v/1.05);p=back[w][p];
    }
    function at(i){
      const pos=clamp(i/step-.5,0,count-1),k=Math.floor(pos);
      return periods[k]+((periods[k+1]||periods[k])-periods[k])*(pos-k);
    }
    return {at,evidence,step};
  }
  function nearest(peaks,t,range){
    let l=0,h=peaks.length;
    while(l<h){const m=(l+h)>>1;if(peaks[m].time<t-range)l=m+1;else h=m}
    let best=null,val=0;
    for(let j=l;j<peaks.length&&peaks[j].time<=t+range;j++){
      const p=peaks[j],v=p.weight*Math.exp(-2*((p.time-t)/range)**2);
      if(v>val){val=v;best=p}
    }
    return best;
  }
  function track(odf,peaks,path){
    const n=odf.length,score=new Float64Array(n),prev=new Int32Array(n);
    let best=-1e10,end=n-1;
    const last=Math.round(peaks.at(-1).time*fps);
    for(let i=0;i<n;i++){
      const p=path.at(i),a=Math.max(0,Math.round(i-1.32*p)),b=Math.round(i-.73*p);
      let high=-1e10,idx=-1;
      if(i<p*1.04)high=0;
      for(let j=a;j<=b;j++){
        const d=(i-j-p)/p,c=score[j]-11.5*d*d;
        if(c>high){high=c;idx=j}
      }
      score[i]=high+odf[i]-.028;prev[i]=idx;
      if(i>=last-p*.86 && i<=last+p*.26&&score[i]>best){best=score[i];end=i}
    }
    const beats=[];
    for(let k=end;k>=0;k=prev[k]){
      let t=k/fps;
      const e=nearest(peaks,t,.035);
      if(e&&Math.abs(t-e.time)<.024)t=e.time;
      beats.push({t,hit:e});
    }
    beats.reverse();
    const first=beats[0];
    if(first && first.t<.020) first.t=0;
    return beats;
  }
  function signature(beats,options,peaks){
    const locked=options.meter&&options.meter!=='auto';
    const acc=beats.map(b=>b.hit?.weight*.55+b.hit?.bass*.28||0);
    const ref=quant(beats.map(b=>b.hit?.level||0),.92)||1;
    for(let i=0;i<beats.length;i++)if(beats[i].hit)acc[i]+=.31*clamp(beats[i].hit.level/ref,0,1.6);
    const center=mean(acc),sd=Math.sqrt(mean(acc.map(x=>(x-center)**2)));
    const unit=acc.map(x=>(x-center)/Math.max(.11,sd));
    const candidates=locked?[meterBeats(options.meter)]:[4,3,5,7];
    let best=-1e6,choice;
    for(const m of candidates){
      const g=[];
      for(let phase=0;phase<m;phase++){
        const vals=[];for(let j=phase;j<unit.length;j+=m)vals.push(unit[j]);
        g.push(mean(vals));
      }
      const spread=Math.sqrt(mean(g.map(x=>x*x)));
      let match=0;
      for(let j=m;j<unit.length;j++)match+=unit[j]*unit[j-m];
      match/=Math.max(1,unit.length-m);
      for(let phase=0;phase<m;phase++){
        const e=clamp((beats.length/m-1)/3);
        let val=(g[phase]*.46+spread*.33+match*.45)*(.4+.6*e)+(phase===0?.24:0)+(m===4?.32:m===3?.08:-.28);
        // Retain the earlier meter in a near tie. A new downbeat position
        // is independent of this prior, and clear meter changes still win.
        if(m===options.previousPulses)val+=.15;
        if(val>best){
          best=val;
          const other=g.filter((_,j)=>j!==phase);
          choice={pulses:m,phase,meter:locked?options.meter:m+'/4',clarity:clamp(.27+.48*spread+.19*(g[phase]-Math.max(...other)),.2,1)};
        }
      }
    }
    // Strong triplet subdivisions over a repeating two-pulse accent suggest 6/8.
    if(!locked&&beats.length>=8){
      let trip=0,half=0;
      for(let j=0;j<beats.length-1;j++){
        const t=beats[j].t,p=beats[j+1].t-t;
        const weight=r=>nearest(peaks,t+p*r,Math.min(.04,p*.09))?.weight||0;
        trip+=Math.min(weight(1/3),weight(2/3));half+=weight(.5);
      }
      if(trip>beats.length*.32&&trip>half*1.75&&choice.pulses===4){
        choice.meter='6/8';choice.pulses=2;choice.phase%=2;
      }
    }
    // Admit a meter change only when strong downbeats repeat in the new
    // grouping. An isolated accent or drum fill should not trigger a change.
    if(!locked && !choice.meter.endsWith('/8') && acc.length>=16){
      const marked=[];
      for(let i=0;i<acc.length;i++){
        const nearby=acc.slice(Math.max(0,i-7),i+8),mid=quant(nearby,.5);
        if(acc[i]>mid+.13 && acc[i]>(acc[i-1]||0)+.07 && acc[i]>(acc[i+1]||0)+.07)marked.push(i);
      }
      const runs=[];
      for(let j=0;j+1<marked.length;){
        const gap=marked[j+1]-marked[j];let k=j+1;
        while(k+1<marked.length && marked[k+1]-marked[k]===gap)k++;
        if([3,4,5,7].includes(gap) && k-j>=3)runs.push({at:marked[j],last:marked[k],gap});
        j=k;
      }
      if(runs.length>=2 && runs[0].at<runs[0].gap && runs.some(run=>run.gap!==runs[0].gap) &&
          runs.every((r,i)=>!i||r.at===runs[i-1].last) &&
          runs.at(-1).last>=acc.length-2*runs.at(-1).gap){
        choice.phase=runs[0].at;choice.pulses=runs[0].gap;choice.meter=choice.pulses+'/4';
        choice.changes=runs;choice.clarity=Math.max(.83,choice.clarity);
      }
    }
    return choice;
  }
  function meterBeats(m){return ({'6/8':2,'9/8':3,'12/8':4})[m]||Number(m.split('/')[0])}
  function quarters(m){const [a,b]=m.split('/').map(Number);return a*4/b}
  // A pulse may be held, but it still consumes just one pulse in the MIDI grid.
  // All consumers (waveform, click, confidence and export) share this clock.
  function pulseLength(bar){
    return (bar.length-(bar.hold?.extra||0))/meterBeats(bar.meter);
  }
  function beatAt(bar,k){
    let elapsed=k*pulseLength(bar);
    if(bar.split!=null){
      // An original tempo change can now fall inside the slower measure.
      // Keep the two slopes, including an odd meter's straddling pulse.
      const f=k/meterBeats(bar.meter);
      const ratio=f<=.5?2*f*bar.split:1-2*(1-f)*(1-bar.split);
      elapsed=ratio*(bar.length-(bar.hold?.extra||0));
    }
    return bar.start+elapsed+(bar.hold&&k>bar.hold.beat?bar.hold.extra:0);
  }
  // Pair beats only after locating all downbeats and pauses. A hold can
  // then fall on either half of a slower pulse without moving the return.
  function halfTimeBars(source){
    const out=[];
    for(let i=0;i<source.length;){
      const a=source[i++],b=source[i],n=meterBeats(a.meter);
      const left=a.length-(a.hold?.extra||0);
      const bar={start:a.start,meter:a.meter};
      if(a.restart)bar.restart=true;
      if(b&&(a.meter!==b.meter||a.hold&&b.hold)){
        // Do not combine different meters or erase a second hold. Close
        // this phrase with a half-length bar in the slower count.
        const [num,den]=a.meter.split('/').map(Number);
        bar.meter=num%2?num+'/'+(den*2):(num/2)+'/'+den;
        bar.length=a.length;
        if(a.hold)bar.hold={beat:Math.floor(a.hold.beat*meterBeats(bar.meter)/n),extra:a.hold.extra};
      }else{
        // An incomplete last measure still has a full musical length. Its
        // audio and click stop at the actual end of the selection.
        const right=b?b.length-(b.hold?.extra||0):left;
        bar.length=a.length+(b?b.length:left);
        if(Math.abs(left-right)>1e-7)bar.split=left/(left+right);
        const hold=a.hold||b?.hold;
        if(hold)bar.hold={beat:Math.floor(((a.hold?0:n)+hold.beat)/2),extra:hold.extra};
        if(b)i++;
      }
      out.push(bar);
    }
    return out;
  }
  // Search for a break in the pulse, not a fixed number of silent samples.
  // Require support on both sides and compare the trough to the new attack.
  // The second test also works when a note rings over the pause.
  function interruptions(input,peaks,path,options) {
    const {x,sr,duration}=input, cuts=[];
    const pulses=options.meter&&options.meter!=='auto'?meterBeats(options.meter):4;
    const power=(a,b)=>{
      const lo=Math.max(0,Math.floor(a*sr)),hi=Math.min(x.length,Math.ceil(b*sr));
      let sum=0;
      for(let k=lo;k<hi;k++)sum+=x[k]*x[k];
      return sum/Math.max(1,hi-lo);
    };
    const strength=(t,p)=>nearest(peaks,t,Math.min(.075,p*.13))?.weight||0;
    function support(t,p,dir){
      let hits=0;
      for(let k=1;k<=5;k++){
        const u=t+dir*k*p;
        if(strength(u,p)>.31)hits++;
      }
      return hits;
    }
    let last=null,previous=null;
    for(let i=0;i<peaks.length;i++){
      const e=peaks[i],t=e.time;
      if(e.weight<.29)continue;
      const prev=previous;
      previous=e;
      if(e.weight<.51)continue;
      const left=last;
      last=e;
      if(!left||!prev)continue;
      const p=path.at((t-1.65)*fps)/fps, post=path.at((t+1.65)*fps)/fps;
      const gap=t-left.time, quietSpan=t-prev.time;
      if(t-(cuts.at(-1)?.time||options.first||0)<p*4.4||duration-t<post*3.4)continue;
      if(gap<p*.49||quietSpan<p*.36)continue;
      const floor=power(t-Math.min(.14,.26*p),t-.022);
      const attack=power(t-.006,t+Math.min(.11,.26*post));
      const quiet=floor<.0049*attack;
      // A subdivision just before a stop can masquerade as an on-time
      // quarter. Require an unusual drop relative to earlier beat tails.
      const prior=strength(t-p,p);
      const drop=quiet && floor<.001*attack && e.weight>.69 && quietSpan>.48*p &&
        (prior<.3 || prior<e.weight*.78 && strength(t-1.5*p,p)>.64) &&
        [4,5,6,7,8,9,10,11].filter(k=>power(t-k*p/4-.06,t-k*p/4)>
          Math.max(25*floor,.004*attack)).length>=5;
      if(!quiet && (gap<1.74*p||quietSpan<1.17*p||gap<2.35*p&&support(t,post,1)<4))continue;
      // Ignore normal attacks, ordinary subdivisions and on-time sparse sections.
      if(!drop && (prior>.54||gap<1.21*p||Math.abs(gap-post)<.1*post))continue;
      // At exactly one missing pulse, compare the next accent with the
      // previous bar. A moved accent suggests a hold, even in mid-measure.
      if(Math.abs(gap-2*p)<p*.11 && Math.abs(p-post)<p*.09 && e.weight<.74 && left.weight<.74){
        let moved=false;
        for(let k=1;k<pulses;k++){
          const after=strength(t+k*post,post);
          if(after>.77&&after>strength(t+(k-pulses)*p,p)+.15)moved=true;
        }
        if(!moved)continue;
      }
      if(support(t,post,1)<2 && gap<2.25*p)continue;
      if(support(left.time,p,-1)<2&&gap<1.55*p&&e.weight<.76)continue;
      cuts.push({time:t,previous:prev.time,index:i});
    }
    return cuts;
  }
  // The continuous tracker operates within a section. It never has to invent
  // intermediate beats in order to connect two independently timed phrases.
  function section(odf,peaks,path,duration,options,weak,lastSection) {
    const fixed=options.meter&&options.meter!=='auto'?options.meter:'4/4';
    const beats=weak?[]:track(odf,peaks,path);
    const sig=beats.length>=3?signature(beats,options,peaks):{meter:fixed,pulses:meterBeats(fixed),phase:0,clarity:0};
    const {meter,pulses,clarity}=sig;
    const firstPeriod=beats.length<3?60*quarters(fixed)/((options.bpm||120)*meterBeats(fixed)):path.at(0)/fps;
    const periodEnd=beats.length<3?firstPeriod:quant(beats.slice(-Math.min(9,beats.length)).map((b,i,a)=>i?b.t-a[i-1].t:0).slice(1))||firstPeriod;
    const anchors=[],meters=[];
    let active=pulses;
    for(let i=sig.phase;i<beats.length;i+=active){
      const change=sig.changes?.find(r=>r.at===i);
      if(change)active=change.gap;
      meters.push(sig.changes?active+'/4':meter);
      // Regress across a few nearby beats only if they lie on a straight grid.
      const grp=beats.slice(Math.max(0,i-3),i+4).filter(b=>b.hit);
      let time=beats[i].t;
      if(grp.length>=4){
        const origin=grp[0].t,intervals=grp.map(b=>Math.round((b.t-origin)*fps/path.at(time*fps)));
        const mx=mean(intervals),my=mean(grp.map(b=>b.t));
        const slope=mean(grp.map((b,j)=>(b.t-my)*(intervals[j]-mx)))/(mean(intervals.map(v=>(v-mx)**2))||1);
        const err=Math.max(...grp.map((b,j)=>Math.abs((intervals[j]-mx)*slope+my-b.t)));
        if(err < (beats[i].hit ? .0024 : .009)) time=(Math.round((time-origin)*fps/path.at(time*fps))-mx)*slope+my;
      }
      if(i===0&&time<.020)time=0;
      anchors.push(time);
    }
    if(!anchors.length)anchors.push(0);
    const firstHit=peaks.find(e=>e.weight>.16)?.time??0;
    if(anchors[0]>0 && anchors[0]-firstHit>firstPeriod*.7 && sig.phase===0 && firstHit<firstPeriod*.18)anchors[0]=0;
    if(options.first!=null && Number.isFinite(options.first)){
      const idx=beats.findIndex(b=>b.t>=options.first-firstPeriod*.48);
      anchors.length=0;anchors.push(options.first);meters.length=0;active=pulses;
      if(idx>=0) for(let j=idx+pulses;j<beats.length;j+=pulses)anchors.push(beats[j].t);
    }
    const last=anchors.at(-1);
    const recent=beats.filter(b=>b.t>last+.08 && b.hit);
    let endingPeriod=periodEnd;
    if(recent.length>=2){
      const v=(recent.at(-1).t-last)/Math.round((recent.at(-1).t-last)/periodEnd);
      if(Math.abs(v-periodEnd)<.12*periodEnd) endingPeriod=v;
    }
    const tail=Math.max(.15,endingPeriod*active);
    if(anchors[0]>=duration)anchors[0]=0;
    if(lastSection){
      while(anchors.at(-1)+tail<duration-.15*periodEnd)anchors.push(anchors.at(-1)+tail);
      while(anchors.length>1 && duration-anchors.at(-1)<periodEnd*.14)anchors.pop();
    }
    const bars=anchors.map((start,i)=>{
      let length=i+1<anchors.length?anchors[i+1]-start:tail;
      if(lastSection&&i===anchors.length-1&&Math.abs(duration-start-length)<Math.min(.035,.02*length))length=duration-start;
      return {start,length,meter:meters[i]||meters.at(-1)||meter};
    });
    return {bars,clarity,evidence:path.evidence,firstPeriod,weak:weak||beats.length<3};
  }
  function mapSections(odf,peaks,path,cuts,options,duration,hint,weak,retry=true) {
    const sections=[],bars=[],rejected=new Set();
    let from=0;
    for(let i=0;i<=cuts.length;i++){
      const left=cuts[i-1],right=cuts[i],offset=left?.time||0;
      const stop=right?Math.min(right.time-.045,right.previous+.11):duration;
      const a=Math.round(offset*fps),b=right?Math.round(stop*fps):odf.length;
      let local=peaks,signal=odf,clock=path,settings=options;
      if(cuts.length){
        const to=right?.index??peaks.length;
        local=peaks.slice(from,to).filter(p=>p.time<=stop).map(p=>({...p,time:p.time-offset}));
        from=to;
        if(local.length<3||b<=a){rejected.add(right||left);continue}
        signal=odf.subarray(a,b);
        clock=periodPath(signal,hint,()=>{},j=>path.at(a+j));
        // The user's first downbeat is relative to the selection, not every section.
        if(left)settings={...options,first:null,previousPulses:bars.length?meterBeats(bars.at(-1).meter):0};
      }
      const part=section(signal,local,clock,stop-offset,settings,weak,!right);
      if(cuts.length&&part.weak){rejected.add(right||left);continue}
      for(const bar of part.bars)bar.start+=offset;
      sections.push({offset,clarity:part.clarity,evidence:part.evidence,weak:part.weak});
      if(left&&bars.length){
        // A return can include a pickup. Let its repeated accent pattern decide
        // how many pulses precede beat one in the new section.
        const next=part.bars[0],prev=bars.at(-1);
        const n=meterBeats(prev.meter),period=prev.length/n;
        const span=next.start-prev.start,nominal=period*n;
        const whole=Math.round(span/nominal);
        if(span<.52*nominal)rejected.add(left);
        else if(whole>1&&Math.abs(span-whole*nominal)<Math.min(.095,.085*period+.002*span)){
          // Resting for a whole number of bars preserves the existing count.
          prev.length=span/whole;
          for(let k=1;k<whole;k++)bars.push({start:prev.start+k*prev.length,length:prev.length,meter:prev.meter});
        }else{
          prev.length=span;
          const extra=span-nominal;
          if(extra>Math.max(.075,.16*period)){
            const pickup=clamp(Math.round((next.start-offset)/part.firstPeriod),0,n-1);
            prev.hold={beat:n-pickup-1,extra};
            next.restart=true;
          }
        }
      }
      for(const bar of part.bars)bars.push(bar);
    }
    // Rejoin spurious boundaries locally before resorting to one continuous
    // pass. A weak fragment should not discard good returns elsewhere.
    if(rejected.size){
      const keep=retry?cuts.filter(c=>!rejected.has(c)):[];
      return mapSections(odf,peaks,path,keep,options,duration,hint,weak,false);
    }
    return {bars,sections};
  }
  // Compare recurring accents at competing beat positions in the same phrase.
  // Even perfectly timed clicks cannot identify beat one if every click is equal.
  function accents(bar,peaks,ref){
    const n=meterBeats(bar.meter),p=pulseLength(bar),out=[];
    for(let i=0;i<n;i++){
      const t=beatAt(bar,i),e=nearest(peaks,t,Math.min(.075,p*.17));
      const near=e?Math.exp(-.5*((t-e.time)/Math.min(.043,p*.11))**2):0;
      out.push(e?near*(e.weight*.47+e.bass*.28+.25*clamp(e.level/ref,0,1.4)):0);
    }
    return out;
  }
  function phaseSupport(acc,local){
    if(acc.length<2)return 0;
    const others=acc.slice(1),lead=acc[0]-Math.max(...others);
    const contrast=acc[0]-mean(others);
    const repetition=clamp((lead*.65+contrast*.35-.012)/.115);
    const onset=clamp(local[0]/.56);
    return onset*(.17+.83*repetition);
  }
  function rescore(bars,context){
    context.profiles=[];
    const all=bars.map(b=>accents(b,context.peaks,context.ref));
    let lo=0;
    for(let i=0;i<bars.length;i++){
      const b=bars[i];
      if(i&&(b.restart||bars[i-1].meter!==b.meter))lo=i;
      const avg=all[i].map(()=>0);
      let count=0;
      for(let j=Math.max(lo,i-3);j<Math.min(i+4,bars.length);j++){
        if(j>i&&(bars[j].restart||bars[j].meter!==b.meter))break;
        for(let k=0;k<avg.length;k++)avg[k]+=all[j][k];
        count++;
      }
      context.profiles.push({start:b.start,meter:b.meter,period:pulseLength(b),avg:avg.map(v=>v/count)});
    }
    for(const bar of bars)bar.confidence=confidence(bar,context);
  }
  function confidence(bar,context) {
    const {peaks,duration}=context;
    if(!peaks.length||context.weak)return 0;
    const n=meterBeats(bar.meter),p=pulseLength(bar);
    let hit=0,align=0,level=0,count=0;
    for(let i=0;i<n;i++){
      const t=beatAt(bar,i);
      if(t>=duration)break;
      const range=Math.min(.085,p*.24),e=nearest(peaks,t,range);
      count++;
      if(!e)continue;
      const close=Math.exp(-.5*((t-e.time)/Math.min(.04,p*.105))**2);
      const v=clamp(e.weight*1.7);
      hit+=close*v;level+=clamp(e.weight*1.28)*close;align+=close*close;
    }
    const {profiles,sections}=context;
    const locate=(list,key)=>{
      let l=0,h=list.length;
      while(l<h){const k=(l+h)>>1;if(list[k][key]<=bar.start+.0001)l=k+1;else h=k}
      return list[Math.max(0,l-1)];
    };
    const sec=locate(sections,'offset');
    const periodicity=sec.evidence[Math.floor((bar.start-sec.offset+p*n/2)/2)]??sec.evidence.at(-1)??0;
    const local=accents(bar,peaks,context.ref),profile=locate(profiles,'start');
    let group=local;
    if(profile.meter===bar.meter){
      const k=Math.round((bar.start-profile.start)/profile.period);
      group=profile.avg.map((_,i)=>profile.avg[(i+k%n+n)%n]);
    }
    const down=phaseSupport(group,local);
    const cover=clamp((duration-bar.start)/bar.length);
    const val=(hit*.32+align*.14+level*.09)/n+periodicity*.14+sec.clarity*.05+down*.26;
    const support=clamp((count?hit/count:0)*2);
    // A held beat has more than one plausible interpretation. Keep that bar
    // in the review filter, without depressing the scores of later measures.
    const uncertainty=bar.hold ? .78 : 1;
    const cap=down<.28 ? .77 : .99;
    return Math.round(100*clamp(val*(.56+.44*support)*(.6+.4*cover)*uncertainty,0,cap));
  }
  function analyze(input,options={},report=()=>{}){
    const {x,sr,duration}=input;
    const {odf,peaks}=transients(x,sr,duration,report);
    const fixed=options.meter&&options.meter!=='auto'?options.meter:'4/4';
    const hint=options.bpm?options.bpm*meterBeats(fixed)/quarters(fixed):0;
    const weak=peaks.length<3 || peaks.filter(p=>p.weight>.22).length<3;
    const path=periodPath(odf,hint,report);
    const cuts=weak?[]:interruptions(input,peaks,path,options);
    report(.79);
    const {bars:detected,sections}=mapSections(odf,peaks,path,cuts,options,duration,hint,weak);
    const bars=options.halfTime?halfTimeBars(detected):detected;
    report(.86);
    const context={peaks,duration,weak:weak||sections[0].weak,sections,clarity:sections[0].clarity,evidence:path.evidence,ref:quant(peaks.map(e=>e.level),.92)||1};
    rescore(bars,context);
    const key=guessKey(input,p=>report(.9+.09*p));
    report(1);
    return {bars,context,key};
  }
  return {activity,proxy,analyze,guessKey,confidence,rescore,quarters,meterBeats,pulseLength,beatAt};
}
var Mapper=makeAnalyzer();
