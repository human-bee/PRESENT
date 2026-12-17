#!/usr/bin/env python3
"""Render a dated PRESENT capture at its original speed, offline.

    python3 render.py runs/main-a-debate [runs/main-b-poll ...]
Only the lower margin is drawn. Measurements are from the recorded events,
never inferred from pixels or captions. Inputs are unmodified.
"""
import argparse, array, base64, hashlib, json, math, os, subprocess, tempfile, wave
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE=Path(__file__).resolve().parent
FONTS=Path(os.environ.get("PRESENT_BENCH_WORKSPACE", BASE.parent.parent))/"public/fonts"
if not FONTS.is_dir():
    FONTS=next((d/"public/fonts" for d in BASE.parents if (d/"public/fonts").is_dir()), FONTS)
RATE=24000
WIDTH=1440
STRIP=120
FPS=15

def probe(path):
    return json.loads(subprocess.check_output(["ffprobe","-v","error","-show_entries",
        "format=duration:stream=codec_type,codec_name,width,height,duration,nb_frames","-of","json",str(path)]))

def length(path):
    info=probe(path)
    frame=next(e for e in info['streams'] if e['codec_type']=='video')
    sec=info.get('format',{}).get('duration')
    if not sec or sec=="N/A":
        last=subprocess.check_output(["ffprobe","-v","error","-select_streams","v:0",
            "-show_entries","packet=pts_time,duration_time","-of","csv=p=0",str(path)]).decode().strip().splitlines()[-1].split(',')
        sec=float(last[0])+(float(last[1]) if len(last)>1 and last[1]!='N/A' else .04)
    return float(sec),frame

def clock(t):
    ms=max(0,round(t*1000))
    return '%02d:%02d:%02d.%03d'%(ms//3600000,ms//60000%60,ms//1000%60,ms%1000)

def items(file):
    if file.exists():
        with file.open() as f:
            for line in f:
                if line.strip():yield json.loads(line)

def edge(samples):
    # Approximate the in-browser probe's 128 samples at 48 kHz.
    for offset in range(0,len(samples),64):
        group=samples[offset:offset+64]
        if sum(x*x for x in group) > 32.768**2*len(group):
            return offset+next((i for i,v in enumerate(group) if abs(v)>32),0)
    raise ValueError("Empty microphone audio")

def audio(run,folder,ref,duration,output):
    mix=array.array('i',[0])*math.ceil(duration*RATE)
    def sec(t):return (t-ref)/1000
    def add(t,pcm):
        pos=round(t*RATE)
        for i in range(max(0,-pos),min(len(pcm),len(mix)-pos)):
            mix[pos+i]+=pcm[i]
    sentences=[]
    human=[]
    for s in run['steps']:
        clip=BASE/s['file']
        if s.get('sha256') and hashlib.sha256(clip.read_bytes()).hexdigest()!=s['sha256']:
            raise ValueError('WAV changed after recording: '+clip.name)
        with wave.open(str(clip),'rb') as f:
            if (f.getframerate(),f.getnchannels(),f.getsampwidth())!=(RATE,1,2):raise ValueError('Expected mono 24kHz PCM16 WAV')
            pcm=array.array('h',f.readframes(clip.stat().st_size//2))
        first,last=sec(s['firstAudible']),sec(s['lastAudible'])
        start=first-edge(pcm)/RATE
        add(start,pcm)
        human.append([s['n'],round(start,3),round(first,3),round(last,3)])
        sentences.append((first,last,s.get('speaker','Morgan'),s['text']))
    count=0
    tail=-10
    segments=[]
    for block in items(folder/'agent.jsonl'):
        if block['rate']!=RATE:raise ValueError("Unexpected agent sample rate")
        pcm=array.array('h',base64.b64decode(block['pcm'],validate=True))
        at=sec(block['at'])
        if abs(at-tail)<0.056:at=tail
        if at-tail>.32 or not segments:segments.append([at,at])
        add(at,pcm)
        tail=at+len(pcm)/RATE
        segments[-1][1]=tail
        count+=1
    # Display agent transcript only where the inbound track was actually audible.
    for s in run['steps']:
        overlaps=[(max(a,sec(s['begin'])), min(b,sec(s['end']))) for a,b in segments
                  if b>sec(s['begin']) and a<sec(s['end']) and b-a>.21]
        if overlaps and s.get('reply','').strip():
            sentences.append((overlaps[0][0],overlaps[-1][1],"PRESENT",s['reply'].strip()))
    peak=max(abs(max(mix)),abs(min(mix)))
    gain=min(1.12,29300/max(1,peak))
    with wave.open(str(output),'wb') as f:
        f.setparams((1,2,RATE,0,'NONE','not compressed'))
        for k in range(0,len(mix),RATE):
            f.writeframesraw(array.array('h',(round(x*gain) for x in mix[k:k+RATE])).tobytes())
    return {'micTimes':human,'agentBuffers':count,'agentSegments':segments,'peak':peak,'gain':gain},sorted(sentences)

@lru_cache(maxsize=12)
def font(weight,size):
    pattern={'book':'jizBR*.ttf','regular':'*opxhTg.ttf','bold':'*RZthTg.ttf','medium':'*kJxhTg.ttf'}[weight]
    return ImageFont.truetype(str(next(FONTS.glob(pattern))),size)

def divide(text,columns=862):
    f=font('medium',24)
    lines=[]
    for word in text.strip().split():
        if not lines or f.getlength(lines[-1]+' '+word)>columns:
            lines.append(word)
        else:lines[-1]+=' '+word
    if len(lines)==1 and f.getlength(lines[0])>760:
        words=lines[0].split()
        if len(words)>1:
            k=min(range(1,len(words)),key=lambda x:abs(len(' '.join(words[:x]))-len(lines[0])/2))
            lines=[' '.join(words[:k]),' '.join(words[k:])]
    return ['\n'.join(lines[i:i+2]) for i in range(0,len(lines),2)]

def latency(x):
    if x is None:return '—'
    return ('−' if x<0 else '')+(f'{abs(x)} ms' if abs(x)<1000 else f'{abs(x)/1000:.2f} s')

def draw(ed,tool,n,total,top,lines,a,b,tone,misses=()):
    bg='#14251e'
    paper='#f6f7ed'
    lime='#d9f791'
    muted='#adc1b4'
    accent={'normal':muted,'pass':lime,'miss':'#ffbd9b'}[tone]
    image=Image.new('RGB',(WIDTH,STRIP),bg)
    d=ImageDraw.Draw(image)
    for i in range(total):
        x0,x1=round(WIDTH*i/total),round(WIDTH*(i+1)/total)-3
        d.rectangle((x0,0,x1,3), fill='#f99b7a' if i+1 in misses else lime if i<n else '#405249')
    d.ellipse((28,36,84,92),fill=lime)
    d.text((56,65),ed.upper(),font=font('bold',29),fill=bg,anchor='mm')
    d.text((103,41),'PRESENT',font=font('bold',15),fill=muted,anchor='lm')
    d.text((102,76),tool.title(),font=font('book',38),fill=paper,anchor='lm')
    d.line((247,23,247,100),fill='#405448')
    d.line((1176,23,1176,100),fill='#405448')
    d.text((277,27),top,font=font('bold',16),fill=lime,anchor='lm')
    for i,line in enumerate(lines.splitlines()):
        f=font('medium',24)
        if f.getlength(line)>873:
            f=ImageFont.truetype(f.path,max(9,int(24*870/f.getlength(line))))
        d.text((276,(61 if '\n' in lines else 74)+30*i),line,font=f,fill=paper,anchor='lm')
    for j,(label,value) in enumerate([a,b]):
        y=44+37*j
        d.text((1200,y),label,font=font('medium',17),fill=muted,anchor='lm')
        d.text((1411,y),value,font=font('bold',19),fill=accent,anchor='rm')
    return image

def sequence(run,ref,duration,sentences,tmp):
    # Each change creates one 120px strip. No uncompressed full-screen frames accumulate.
    sec=lambda t:(t-ref)/1000
    cuts={0.,duration}
    def cut(t):
        if 0<t<duration:cuts.add(t)
    pages=[]
    for begin,end,speaker,words in sentences:
        pieces=divide(words)
        cursor=begin
        for index,part in enumerate(pieces):
            finish=cursor+(end-begin)*len(part)/sum(map(len,pieces))
            if index==len(pieces)-1:finish=end
            pages.append((cursor,finish,speaker,part))
            cut(cursor);cut(finish);cursor=finish
    turns=run['steps']
    for r in turns:
        for key in ['begin','lastAudible','end']:cut(sec(r[key]))
        for key in ['frame','peerFrame']:
            if r['ms'].get(key)!=None:cut(sec(r['lastAudible']+r['ms'][key]))
    for key in ['voiceStart','ready','end']:
        if run.get(key):cut(sec(run[key]))
    human=run.get('human') or {}
    if human.get('at'):cut(sec(human['at']))
    def display(t):
        curr=next((s for s in reversed(turns) if sec(s['begin'])<=t),None)
        if not curr:
            if run.get('ready') and sec(run['ready'])<=t:
                return 0,'VOICE SESSION','The room is ready for the first request.',('Mode','Talk' if run['tool']=='mixed' else 'Quiet'),('Turns',str(len(turns))),'normal'
            if run.get('voiceStart') and sec(run['voiceStart'])<=t:
                return 0,'MICROPHONE','Connecting the voice agent.',('Input','Speech'),('View','Canvas'),'normal'
            if human.get('at') and sec(human['at'])<=t:
                return 0,'SHARED CANVAS',human['action'],('Input','Controls'),('View','Canvas'),'normal'
            return 0,'ROOM SETUP','Opening the shared workspace.',('Input','Controls'),('View','Canvas'),'normal'
        n=curr['n']
        if run.get('end') and sec(run['end'])<=t:
            passed=sum(bool(s['passed']) for s in turns)
            return n,'SESSION ENDED','Each turn was checked in both browsers.',('Passed',f'{passed} / {len(turns)}'),('Missed',str(len(turns)-passed)),'normal'
        active=next(((speaker,line) for start,stop,speaker,line in reversed(pages) if start<=t<stop),None)
        label,talk=active or ('REQUEST',curr.get('goal','Checking the canvas'))
        top=f"{n:02d}   /   {len(turns):02d}       {label.upper()}      {('·   REPLIES ON' if curr['mode']=='conversation' else '·   QUIET')}"
        if t>=sec(curr['end']) and (curr.get('ambiguous') or n==8 or not curr['passed']):
            how='Held' if curr['passed'] else 'Miss'
            return n,top,talk,('Result',how),('Changes',str(curr.get('mutations','—'))),'pass' if curr['passed'] else 'miss'
        ms=curr['ms']
        def visible(key):
            x=ms.get(key)
            return x if x!=None and sec(curr['lastAudible']+x)<=t else None
        frame,peer=visible('frame'),visible('peerFrame')
        return n,top,talk,('Canvas',latency(frame)),('Peer',latency(peer)),'pass' if frame!=None and peer!=None else 'normal'
    events=[]
    for t in sorted(cuts)[:-1]:
        misses=tuple(x['n'] for x in turns if not x['passed'] and sec(x['end'])<=t+.0001)
        desc=(*display(t+0.0001),misses)
        if not events or desc!=events[-1][1]:
            events.append((t,desc))
    data=['ffconcat version 1.0']
    last=-1
    for idx,(t,desc) in enumerate(events):
        start=round(t*25)
        stop=round(events[idx+1][0]*25) if idx+1<len(events) else math.ceil(duration*25)+5
        if stop<=start:continue
        file=f'cue{idx:04}.png'
        draw(run['edition'],run['tool'],desc[0],len(turns),*desc[1:]).save(tmp/file,compress_level=1)
        data.extend(['file '+file,f'duration {(stop-start)/25:.3f}'])
        last=idx
    data.append(f'file cue{last:04}.png')
    (tmp/'strip.ffconcat').write_text('\n'.join(data)+'\n')
    captions=['WEBVTT','']
    for a,b,speaker,text in pages:
        if a>=duration or b<=0:continue
        captions.extend([f'{clock(a)} --> {clock(min(duration,b))}',speaker+' · '+text,''])
    (tmp/'voices.vtt').write_text('\n'.join(captions)+'\n')

def render(folder,outdir):
    folder=folder.resolve()
    run=json.loads((folder/'result.json').read_text())
    src=folder/'raw.webm'
    raw,frame=length(src)
    if not 0<raw<450:raise ValueError('Recording duration out of bounds')
    if (frame['width'],frame['height'])!=(1440,960):raise ValueError('Unexpected recording size')
    start=run['videoEnd']-raw*1000
    if abs(start-run['recordTime'])>4000:
        raise ValueError('Inconsistent browser timestamps. Check video drift before rendering.')
    run.setdefault('steps',[])
    if run.get('status')=='complete' and not run['steps']:raise ValueError('Completed capture has no turns')
    out=Path(outdir).resolve() if outdir else folder
    out.mkdir(parents=True,exist_ok=True)
    with tempfile.TemporaryDirectory(dir=out,prefix='.film-') as tmp:
        temp=Path(tmp)
        metadata,speech=audio(run,folder,start,raw,temp/'sound.wav')
        sequence(run,start,raw,speech,temp)
        video=temp/'run.mp4'
        for crf in [19,23]:
            maxk=max(240,min(2600,int(15_000_000*8/raw/1000)-100))
            if crf==23:maxk=round(maxk*.8)
            cmd=['ffmpeg','-nostdin','-v','error','-y','-filter_complex_threads','1','-threads','2','-i',str(src),
                 '-threads','1','-f','concat','-safe','1','-i',str(temp/'strip.ffconcat'),'-i',str(temp/'sound.wav'),
                 '-filter_complex',f'[0:v]setpts=PTS-STARTPTS,fps={FPS},setsar=1,format=yuv420p[screen];[1:v]fps={FPS},setsar=1,format=yuv420p[band];[screen][band]vstack=inputs=2:shortest=1[out]',
                 '-map','[out]','-map','2:a:0','-c:v','libx264','-threads','2','-crf',str(crf),'-preset','veryfast',
                 '-maxrate',f'{maxk}k','-bufsize',f'{maxk*2}k','-g',str(FPS*3),'-pix_fmt','yuv420p',
                 '-c:a','aac','-b:a','96k','-movflags','+faststart','-t',f'{raw:.5f}',
                 '-metadata',f"title=PRESENT · {run['tool'].title()} · {run['edition'].upper()}",str(video)]
            subprocess.run(cmd,check=True)
            if video.stat().st_size<16_000_000:break
        info=probe(video)
        if [s['codec_name'] for s in info['streams']]!=['h264','aac']:raise ValueError('Unexpected output codecs')
        if any(abs(float(s['duration'])-raw)>.20 for s in info['streams']):raise ValueError('Output duration differs from source')
        metadata.update({'videoEpoch':start,'recordTime':run['recordTime'],'sourceDuration':raw,'probe':info,'bytes':video.stat().st_size,'crf':crf,'fps':FPS})
        (temp/'video.json').write_text(json.dumps(metadata,indent=2)+'\n')
        for name in ('voices.vtt','video.json','run.mp4'):
            os.replace(temp/name,out/name)
        print(folder.name,round(raw,2),'seconds,',len(run['steps']),'turns,',metadata['agentBuffers'],'agent buffers,',metadata['bytes'],'bytes',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run',nargs='+',type=Path)
    parser.add_argument('--out',type=Path,help='Override output folder for one run')
    args=parser.parse_args()
    if args.out and len(args.run)>1:parser.error('--out requires a single capture')
    for folder in args.run:render(folder,args.out)
