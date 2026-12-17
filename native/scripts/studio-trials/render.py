#!/usr/bin/env python3
"""Render a dated PRESENT capture at its original speed, offline.

    python3 render.py runs/live-a runs/live-b runs/live-c
    python3 render.py --compare runs/live-a runs/live-b runs/live-c
Only the lower margin is drawn. Measurements are from the recorded events,
never inferred from pixels or captions. Inputs are unmodified.
"""
import argparse, array, base64, hashlib, json, math, os, subprocess, tempfile, wave
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE=Path(__file__).resolve().parent
FONTS=Path(os.environ.get("PRESENT_BENCH_WORKSPACE", BASE.parent.parent/"workspace"))/"public/fonts"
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

def role(speaker):
    if speaker in ('Host','Guest'):return speaker+' · POLITICO adaptation'
    if speaker=='Producer':return 'Producer · added for this test'
    return speaker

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
        sentences.append((first,last,role(s['speaker']),s['text']))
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

@lru_cache(maxsize=96)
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
    d.text((102,76),DESIGNS.get(ed,tool.title()),font=font('book',27 if ed=='b' else 32),fill=paper,anchor='lm')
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

DESIGNS={'a':'The floor','b':'Open gallery','c':'The record'}

def shot_text(run,shot,now):
    """Only describe a camera cut backed by a real trace. Never substitute a sample source."""
    key=shot.get("shot") or ""
    scene=next((s for s in run.get("scenes",[]) if s.get('shot')==key and s['at']==shot['at']),{})
    if key=='reference-wall':
        return 'RESEARCH WALL','The camera moves from the live desk to the reference material on the canvas.'
    if key=='clippings':
        if run.get('clipTime') and now>=run['clipTime']:
            observed=[item for item in run.get('clippings',[]) if item.get('visible')]
            crops=sum(bool(i.get('crop')) for i in observed)
            excerpts=sum(bool(i.get('excerpt')) for i in observed)
            if crops or excerpts:
                return 'CANVAS CLIPPINGS',f'Visible source images  {crops}     /     Text excerpts  {excerpts}'
        return 'CANVAS CLIPPINGS','Inspect the source material in place on the board.'
    if key=='desk-after-clips':return 'LIVE DESK','Return to the discussion.'
    if key=='native-overview':return 'CANVAS','The timer, audience poll and debate share one board.'
    if key=='native-debate':return 'DEBATE',run['topic']
    if key=='desk-ready':return 'LIVE DESK',run['question']
    if key=='desk-researching':return 'RESEARCH IN PROGRESS','The desk is waiting for source material.'
    if key.startswith('desk-comparison-'):
        return 'SOURCE CHECK',('Compare the evidence diagram with a source.' if scene.get('diagram') else 'Open the sources behind the argument.')
    if key.startswith('source-library-'):
        return 'SOURCES','Browse the documents and reporting linked to the debate.'
    if key.startswith('source-detail-') and scene.get('sourceDetail'):
        label='SOURCE '+str(int(scene.get("sourceIndex") or 0)+1).zfill(2)
        if scene.get('snippet') and scene.get('crop'):return label,'Read the excerpt beside its source image.'
        if scene.get('snippet'):return label,'Read the passage in the source panel.'
        if scene.get('crop'):return label,'Inspect the captured document.'
        return label,'Review the source and its link to the original.'
    if key=='linked-question':
        return 'QUESTION THREAD',scene.get('questionText') or 'Inspect the selected question and its responses.'
    if key=='host-question':
        row=next((s for s in run['steps'] if s['n']==9),{})
        q=scene.get('questionText') if scene.get('questionId') else None
        return ('HOST QUESTION',q) if q else ('HOST QUESTION  ·  TEST GOAL',row.get('goal','Check how the question was recorded.'))
    if key=='argument-detail' and scene.get('claimDetail'):return 'ARGUMENT DETAIL','Inspect the argument, its context and the words it came from.'
    if key.startswith('return-from-'):return 'LIVE DESK','Return to the discussion.'
    if key=='desk-final' and now-shot['at']<3230:
        return 'FINAL DESK',run['question']
    return None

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
    waves=[x for x in run.get('audience',[]) if x.get('at') and x.get('end')]
    shots=run.get('cuts',[])
    for w in waves:
        cut(sec(w['at']));cut(sec(w['end']))
    for shot in shots:
        cut(sec(shot['at']))
        if shot.get('shot') in ('desk-final','rounds'):cut(sec(shot['at'])+(3.23 if shot['shot']=='desk-final' else 2.65))
    for key in ['researchSeen','loadingSeen','fullBriefAt','scorecardAt','clipTime']:
        if run.get(key):cut(sec(run[key]))
    def display(t):
        curr=next((s for s in reversed(turns) if sec(s['begin'])<=t),None)
        n=curr['n'] if curr else 0
        def seen(key):return bool(run.get(key) and sec(run[key])<=t)
        lastshot=next((x for x in reversed(shots) if sec(x['at'])<=t),{})
        prefix=f"{n:02d}   /   {len(turns):02d}       "
        studio=('Mic','Shared'),('Mode','Quiet')
        active=next(((speaker,line) for start,stop,speaker,line in reversed(pages) if start<=t<stop),None)
        if not active and lastshot and (not curr or lastshot['at']>=curr['end']) and (curr or not seen('voiceStart')):
            caption=shot_text(run,lastshot,ref+t*1000)
            if caption:
                title,detail=caption
                grouping=divide(detail)
                if len(grouping)>1:detail=grouping[0]+'…'
                elif grouping:detail=grouping[0]
                tail=('View','Desk' if lastshot['kind']=='desk' else 'Canvas'),('Turn',str(n) if n else 'Setup')
                return n,prefix+title,detail,*tail,'normal'
        if not curr:
            if seen('voiceStart'):
                return 0,'SHARED MICROPHONE','Host and guest dialogue is adapted from POLITICO.\nProducer lines were added to test the room controls.',*studio,'normal'
            if human.get('at') and sec(human['at'])<=t:
                return 0,'SIMULATED AUDIENCE',human['action'],('Input','Controls'),('View','Canvas'),'normal'
            return 0,'POLITICO ADAPTATION    ·    SYNTHETIC VOICES',run['question'],('Input','Speech'),('View','Canvas'),'normal'
        if not active:
            wave=next((w for w in reversed(waves) if sec(w['at'])<=t and w['n']==n),None)
            if lastshot.get('kind')=='research':
                counts=(run.get('research') or {}).get('counts',{})
                if lastshot.get('shot')=='research-loading':
                    return n,'SOURCE CHECK    ·    IN PROGRESS','The room is looking for sources for a claim.',('View','Research'),('State','Loading'),'normal'
                if lastshot.get('shot')=='research-error':
                    return n,'SOURCE CHECK','The research panel reported an error.',('View','Research'),('State','Error'),'miss'
                if seen('fullBriefAt'):label='READING THE BRIEF'
                else:label='RESEARCH ON THE CANVAS'
                if lastshot.get('shot')=='research-final' and counts:
                    return n,label,'Compare the reporting with the primary documents.',('Primary',str(counts['primary'])),('News',str(counts['news'])),'normal'
                return n,label,'The room has opened the research panel.',('View','Research'),('Turn',str(n)),'normal'
            if seen('end'):
                passed=sum(bool(s['passed']) for s in turns)
                scores=('Passed',f'{passed} / {len(turns)}'),('Missed',str(len(turns)-passed))
                if seen('scorecardAt') and lastshot.get('shot')=='hearing':
                    return n,'SCORECARD    ·    SIMULATED AUDIENCE','Comparing the recorded claims with the audience ballot.',*scores,'normal'
                if lastshot.get('shot')=='rounds' and t-sec(lastshot['at'])<2.65:
                    return n,'DEBATE    ·    REVIEW','Returning to the arguments on both sides.',*scores,'normal'
                return n,'VOICE SESSION ENDED    ·    SYNTHETIC VOICES','The results reflect the recorded checks in two browsers.',*scores,'normal'
            if wave:
                if t<sec(wave['end']):
                    return n,prefix+'SIMULATED AUDIENCE','Ballots are being submitted to the shared poll.',('Wave',str(wave['index']+1)),('View','Poll'),'normal'
                tally=wave.get('counts',[])
                if len(tally)==3:
                    line='Require disclosure  %d     /     Voluntary  %d     /     Undecided  %d'%tuple(tally)
                    return n,prefix+'SIMULATED AUDIENCE',line,('Ballots',str(sum(tally))),('Wave',str(wave['index']+1)),'normal'
        label,talk=active or ('TEST GOAL',curr['goal'])
        top=prefix+label.upper()+('    ·    SYNTHETIC VOICE' if active else '')
        if not active and t>=sec(curr['end']) and (curr.get('kind')=='hold' or not curr['passed']):
            how='Held' if curr['passed'] else 'Miss'
            return n,top,talk,('Result',how),('View','Canvas'),'pass' if curr['passed'] else 'miss'
        ms=curr['ms']
        def visible(key):
            x=ms.get(key)
            return x if x is not None and sec(curr['lastAudible']+x)<=t else None
        frame,peer=visible('frame'),visible('peerFrame')
        return n,top,talk,('Canvas',latency(frame)),('Peer',latency(peer)),'pass' if frame is not None and peer is not None else 'normal'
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
    if not 0<raw<1000:raise ValueError('Recording duration out of bounds')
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
            maxk=max(240,min(2600,int(39_000_000*8/raw/1000)-100))
            if crf==23:maxk=round(maxk*.8)
            cmd=['ffmpeg','-nostdin','-v','error','-y','-filter_complex_threads','1','-threads','2','-i',str(src),
                 '-threads','1','-f','concat','-safe','1','-i',str(temp/'strip.ffconcat'),'-i',str(temp/'sound.wav'),
                 '-filter_complex',f'[0:v]setpts=PTS-STARTPTS,fps={FPS},setsar=1,format=yuv420p[screen];[1:v]fps={FPS},setsar=1,format=yuv420p[band];[screen][band]vstack=inputs=2:shortest=1[out]',
                 '-map','[out]','-map','2:a:0','-c:v','libx264','-threads','2','-crf',str(crf),'-preset','veryfast',
                 '-maxrate',f'{maxk}k','-bufsize',f'{maxk*2}k','-g',str(FPS*3),'-pix_fmt','yuv420p',
                 '-c:a','aac','-b:a','96k','-movflags','+faststart','-t',f'{raw:.5f}',
                 '-metadata',f"title=PRESENT · {DESIGNS[run['edition']]} · POLITICO adaptation with synthetic voices" ,str(video)]
            subprocess.run(cmd,check=True)
            if video.stat().st_size<40_000_000:break
        info=probe(video)
        if [s['codec_name'] for s in info['streams']]!=['h264','aac']:raise ValueError('Unexpected output codecs')
        if any(abs(float(s['duration'])-raw)>.20 for s in info['streams']):raise ValueError('Output duration differs from source')
        metadata.update({'videoEpoch':start,'recordTime':run['recordTime'],'sourceDuration':raw,'probe':info,'bytes':video.stat().st_size,'crf':crf,'fps':FPS})
        (temp/'video.json').write_text(json.dumps(metadata,indent=2)+'\n')
        for name in ('voices.vtt','video.json','run.mp4'):
            os.replace(temp/name,out/name)
        print(folder.name,round(raw,2),'seconds,',len(run['steps']),'turns,',metadata['agentBuffers'],'agent buffers,',metadata['bytes'],'bytes',flush=True)

# Comparison reel. One trimmed segment per synchronized turn or actual camera
# move. Each lower panel enlarges a region of the very same video frame.
NAMES={'question':'Question','argument':'Argument','claim':'Claim detail',
       'source':'Document','diagram':'Evidence','audience':'Audience','clock':'Timer',
       'snippet':'Source text','crop':'Source image','desk':'Desk','board':'Board'}
BG='#14251e'
INK='#f6f7ed'
MUTED='#adc1b4'
LIME='#d9f791'
PEACH='#ffbd9b'
W=1920
UNIT=624
GAP=12

def crop(box,shape,border):
    """Preserve the subject's aspect, include context, stay within 1440×960."""
    x,y,w,h=box
    if w<=0 or h<=0:raise ValueError('Missing crop')
    span=max(w+border,h*shape+border)
    span=min(1440,960*shape,span)
    cw=2*int(span/2)
    ch=2*int(span/2/shape)
    cx=2*round((x+w/2-cw/2)/2)
    cy=2*round((y+h/2-ch/2)/2)
    return cw,ch,max(0,min(cx,1440-cw)),max(0,min(cy,960-ch))

def regions(bounds,want):
    bounds=bounds or {}
    desk=bounds.get('desk') or [0,0,1440,960]
    focus=next((key for key in want if bounds.get(key)),None)
    box=bounds.get(focus) or desk
    if not focus:focus='desk' if bounds.get('desk') else 'board'
    # A narrow focal region needs modest padding to keep small type legible.
    # Do not clip off the second side of a linked element or an entire source.
    return {'field':crop(desk,UNIT/416,14),'detail':crop(box,UNIT/352,42),'label':NAMES[focus]}

def video_source(path):
    r=json.loads((path/'result.json').read_text())
    if r.get('status')!='complete':raise ValueError(f'{path.name} is not a complete live run')
    src=path/'raw.webm'
    duration,frame=length(src)
    if (frame['width'],frame['height'])!=(1440,960):raise ValueError('Expected 1440 × 960')
    start=r['videoEnd']-duration*1000
    if abs(start-r['recordTime'])>4000:raise ValueError(f'Timing drift in {path}')
    return {'run':r,'path':src,'epoch':start,'edition':r['edition'],'duration':duration}

def speech_segment(sources,n):
    rows=[next((s for s in src['run']['steps'] if s['n']==n),None) for src in sources]
    if not all(rows):raise ValueError(f'Missing turn {n}')
    if len({s['text'] for s in rows})!=1 or len({s['sha256'] for s in rows})!=1:
        raise ValueError('Different spoken inputs at turn '+str(n))
    # End-of-speech is a measured event in every client. Align at that precise
    # point even if the individual Web Audio contexts had different start gaps.
    step=rows[0]
    wav=BASE/step['file']
    if hashlib.sha256(wav.read_bytes()).hexdigest()!=step['sha256']:
        raise ValueError('Wrong WAV for comparison')
    with wave.open(str(wav),'rb') as f:
        if (f.getframerate(),f.getnchannels(),f.getsampwidth())!=(RATE,1,2):
            raise ValueError("Expected 24 kHz mono voice")
        pcm=array.array('h',f.readframes(wav.stat().st_size//2))
    lead=max((s['lastAudible']-s['firstAudible'])/1000 for s in rows)+.23
    after=max((s['end']-s['lastAudible'])/1000 for s in rows)
    count=math.ceil(FPS*(lead+after+1.40))
    pad=lead-((step['lastAudible']-step['firstAudible'])/1000)-edge(pcm)/RATE
    moment={9:'The host asks a question',10:'The guest responds',12:'The guest qualifies the argument'}[n]
    parts=[]
    for s,src in zip(rows,sources):
        t=(s['lastAudible']-src['epoch'])/1000-lead
        desk=(s.get('visual') or [{}])[0].get('desk') or {}
        focus=['question'] if n==9 else ['argument','question']
        check=(s['end']-s['lastAudible'])/1000+lead
        pair=s['ms'].get('both')
        region=regions(desk.get('bounds'),focus)
        parts.append(dict(region,start=t,stop=check,ms=pair,passed=s['passed'],number=n))
    return {'turn':n,'heading':moment,'details':parts,'frames':count,'lead':lead,
            'say':step['text'],'role':role(step['speaker']),'pad':pad,'pcm':pcm}

def scene_segment(sources,prefix,title,explanation,seconds,focus,require=None):
    parts=[]
    for src in sources:
        r=src['run']
        choices=[sc for sc in r['scenes'] if sc['shot'].startswith(prefix) and
                 (not require or sc.get(require)) and sc.get('visible',False)]
        if not choices:return None
        choice=choices[0]
        start=(choice['at']-src['epoch'])/1000
        nextcut=min([s['at'] for s in r['cuts'] if s['at']>choice['at']]+[r['videoEnd']])
        seconds=min(seconds,(nextcut-choice['at'])/1000-.21)
        parts.append(dict(regions(choice.get('bounds'),focus),start=start,shot=choice['shot']))
    if seconds<.8:return None
    frames=max(1,int(seconds*FPS))
    return {'turn':None,'heading':title,'details':parts,'frames':frames,
            'say':explanation,'role':'Recorded close-up'}

def vote_segment(sources):
    pieces=[]
    for src in sources:
        data=src['run']
        wave=next((x for x in data.get('audience',[]) if x['n']==12 and x.get('counts')),None)
        if not wave:return None
        origin=next(s for s in data['steps'] if s['n']==12)
        bounds=(origin.get('visual') or [{}])[0].get('desk',{}).get('bounds')
        if not bounds or not bounds.get('audience'):return None
        start=(wave['at']-src['epoch'])/1000-.18
        pieces.append(dict(regions(bounds,['audience']),start=start,
                           tally=wave['counts'],stop=(wave['end']-wave['at'])/1000+.18))
    return {'turn':None,'heading':'Simulated audience','details':pieces,'frames':math.ceil((max(x['stop'] for x in pieces)+1.4)*FPS),
            'say':'Final ballots are listed in this order — require disclosure, keep it voluntary, undecided.',
            'role':'Vote updates'}

def recorded_clipping(src):
    """Recover a measured card when data-kind shadowed the observer's key.

    Geometry only. No screenshot pixels go into the movie. source-strip.ts
    places at most four equal columns, centered by observe.mjs m.center.
    Find a rendered clipping by its pale-blue or warm ivory gutters,
    requiring title and excerpt ink in the recorded PNG for the same cut.
    """
    frame=src['path'].parent/'clippings.png'
    if not frame.is_file():return None
    with Image.open(frame) as still:
        if still.size!=(1440,960):return None
        p=still.load()
        def paper(x,y,news):
            r,g,b=p[x,y][:3]
            if news:return abs(r-240)<3 and abs(g-245)<3 and abs(b-251)<3 and b-r>=8
            return r>=253 and abs(g-252)<3 and abs(b-245)<3 and r-b>6
        # Four-up camera bounds. Prefer the first news report in column 3.
        for news,col in [(True,2),(True,3),(True,0),(True,1),(False,1),(False,0)]:
            x=round(51+col*(1338*497.5/1970))
            w=round(1338*477.5/1970)
            ys=[y for y in range(116,805) if paper(x+6,y,news) and paper(x+w-7,y,news)]
            if len(ys)<218:continue
            top,bot=ys[0],ys[-1]
            if not 236<bot-top<274:continue
            def ink(a,b):
                return sum(max(p[i,j][:3])<162 for j in range(a,b) for i in range(x+13,x+w-13))
            if ink(top+9,top+71)<140 or ink(top+126,bot-30)<75:continue
            return [x,top,w,bot-top+1]
    return None

def clippings_segment(sources):
    details=[]
    duration=4.95
    for src in sources:
        run=src['run']
        at=run.get('clipTime')
        if not at:return None
        shot=next((s for s in reversed(run['cuts']) if s['at']<=at),None)
        if not shot or shot['shot']!='clippings':return None
        # The settled camera precedes clipTime because the observer polls for
        # a missing kind. Stay inside the measured hold, allowing headroom for
        # both browser recording drift and the next 530ms camera transition.
        nextcut=min([s['at'] for s in run['cuts'] if s['at']>at]+[run['videoEnd']])
        first=max(shot['at']+350,at-1350)
        start=(first-src['epoch'])/1000
        duration=min(duration,(nextcut-first)/1000-1.58,src['duration']-start-.15)
        candidates=sorted([c for c in run.get('clippings',[]) if c.get('visible') and c.get('rect') and
                           (c.get('crop') or c.get('excerpt'))], key=lambda c:(not c.get('excerpt'),c['rect'][0]))
        rect=candidates[0]['rect'] if candidates else recorded_clipping(src)
        if not rect:return None
        x,y,w,h=rect
        # Keep the entire canvas in the upper pane. Magnify only the
        # publisher, title, capture and excerpt below, excluding blank space.
        focus=[x,y,w,min(h,.61*w)]
        detail=crop(focus,UNIT/352,10)
        details.append(dict(field=(1440,960,0,0),detail=detail,start=start,
                            label='Clipping',shot='clippings',rect=rect,
                            geometry='observer' if candidates else 'recorded clipping bounds'))
    if duration<1.25:return None
    return {'turn':None,'heading':'Canvas clippings','details':details,'frames':int(duration*FPS),
            'say':'Each lower panel enlarges one document from that recording. Sources may differ.',
            'role':'Recorded close-up'}

def overview_segment(sources,n):
    details=[]
    # These are the measured Playwright viewport and exact fixture placement
    # in observe.mjs. The room camera fits all three objects using m.center.
    z=min(1.16,(1440-102)/2370,(960-260)/880)
    x=720-z*1185
    y=480-54-z*440
    key='clock' if n==3 else 'audience'
    box=[x+1610*z,y if n==3 else y+398*z,760*z,(368 if n==3 else 482)*z]
    for src in sources:
        run=src['run']
        shot=next((c for c in run['cuts'] if c.get('shot')=='native-vote-'+str(n)),None)
        if not shot:return None
        details.append(dict(regions({key:box},[key]),start=(shot['at']-src['epoch'])/1000,shot=shot['shot']))
    return {'turn':None,'heading':'Shared timer' if n==3 else 'The live ballot','details':details,'frames':int(2.9*FPS),
            'say':'The three original canvas controls before the next voice turn.' if n==3 else 'How each canvas presents the third wave of simulated voting.',
            'role':'The native canvas    ·    Simulated audience'}

def build_scenes(sources):
    parts=[]
    opening=overview_segment(sources,3)
    if opening:parts.append(opening)
    parts.extend([speech_segment(sources,9),speech_segment(sources,10)])
    for spec in [
        ('linked-question','Question thread','The desk filters the arguments by the selected question.',2.15,['argument','question']),
        ('argument-detail','Inspect a claim','Read the selected claim in context. Each recording follows its own live output.',3.9,['claim'],'claimDetail'),
        ('source-detail-','Read a source','Each desk opens a source from its own research results. The documents may differ.',4.95,['source'],'sourceDetail')]:
        moment=scene_segment(sources,*spec)
        if moment:parts.append(moment)
    clips=clippings_segment(sources)
    if clips:parts.append(clips)
    parts.append(speech_segment(sources,12))
    vote=vote_segment(sources)
    if vote:parts.append(vote)
    overview=overview_segment(sources,12)
    if overview:parts.append(overview)
    end=scene_segment(sources,'desk-final','Final desk','Review the timer, audience ballot and arguments at the end of each session.',2.98,['diagram','audience','question'])
    if end:parts.append(end)
    return parts

def messages(piece,second):
    # Retain the exact shared utterance while speech plays. The front-of-house
    # and lower insert are synchronized to the same clock in every column.
    voice=piece['turn']
    details=piece['details']
    lead=piece.get('lead',0)
    lines=divide(piece['say'],1450)
    if voice and second>=lead:
        body='The time shown runs from the end of speech to a matching frame in both browsers.'
        role_text='RESULT'
    else:
        total=max(.1,lead-.2) if voice else piece['frames']/FPS
        fraction=max(0,(second-(.15 if voice else 0))/total)
        k=0
        while k<len(lines)-1 and sum(len(s) for s in lines[:k+1])<fraction*sum(map(len,lines)):k+=1
        body=lines[k]
        role_text=piece['role'].upper()+('   ·   SYNTHETIC VOICE' if voice else '')
    labels=[]
    for part in details:
        tone=MUTED
        held=second>=part.get('stop',math.inf)
        if voice:
            if held:
                if part['passed'] and part['ms'] is not None:txt=latency(part['ms'])+'  ·  held';tone=LIME
                else:txt='Miss  ·  held';tone=PEACH
            elif part['ms'] is not None and second>=lead+part['ms']/1000:
                txt=latency(part['ms'])+'  ·  both';tone=LIME
            elif second>=lead:txt='Checking'
            else:txt='Listening'
        elif 'tally' in part:
            txt='  /  '.join(map(str,part['tally']))+'  ·  held' if held else 'Voting'
        else:txt='Replay'
        labels.append((part['label'],txt,tone))
    return (role_text,body,tuple(labels))

def band(piece,labels):
    # Top, middle and lower straps in one sparse PNG stream. Camera footage
    # goes from the source videos directly through ffmpeg, never through PIL.
    img=Image.new('RGB',(W,312),BG)
    d=ImageDraw.Draw(img)
    role_text,body,panels=labels
    for i,(ed,(detail,state,color)) in enumerate(zip('abc',panels)):
        x=GAP+i*(UNIT+GAP)
        d.ellipse((x+7,12,x+55,60),fill=LIME)
        d.text((x+31,37),ed.upper(),font=font('bold',25),anchor='mm',fill=BG)
        d.text((x+72,37),DESIGNS[ed],font=font('book',36),anchor='lm',fill=INK)
        d.text((x+UNIT-9,38),'PRESENT    /    STUDIO',font=font('bold',16),anchor='rm',fill=MUTED)
        d.text((x+8,107),detail+'  ·  detail',font=font('medium',22),anchor='lm',fill=INK)
        d.text((x+UNIT-8,107),state,font=font('bold',23),anchor='rm',fill=color)
        d.rectangle((x,151,x+UNIT,154),fill='#384f42')
    turn=piece['turn']
    d.text((26,193),f"TURN   {turn:02d}" if turn else "STUDIO",font=font('bold',19),anchor='lm',fill=LIME)
    title=piece['heading']
    f=font('book',33)
    if f.getlength(title)>327:f=font('book',int(33*325/f.getlength(title)))
    d.text((26,242),title,font=f,anchor='lm',fill=INK)
    d.line((374,176,374,283),fill='#405448',width=2)
    d.text((403,185),role_text,font=font('bold',17),anchor='lm',fill=LIME)
    for i,line in enumerate(body.splitlines()):
        f=font('medium',28)
        if f.getlength(line)>1470:f=font('medium',int(28*1460/f.getlength(line)))
        d.text((403,(227 if '\n' in body else 246)+i*36),line,font=f,anchor='lm',fill=INK)
    return img

def compare_segment(tmp,index,sources,part):
    count=part['frames']
    marks=[]
    for k in range(count):
        state=messages(part,k/FPS)
        if not marks or marks[-1][1]!=state:marks.append((k,state))
    data=['ffconcat version 1.0']
    for i,(at,mark) in enumerate(marks):
        last=marks[i+1][0] if i+1<len(marks) else count+4
        filename=f'{index}-{i}.png'
        band(part,mark).save(tmp/filename,compress_level=1)
        data.extend(['file '+filename,f'duration {(last-at)/FPS:.6f}'])
    data.append('file '+filename)
    (tmp/'band.ffconcat').write_text('\n'.join(data)+'\n')
    cmd=['ffmpeg','-nostdin','-v','error','-y','-filter_complex_threads','1']
    filters=[]
    for i,(src,info) in enumerate(zip(sources,part['details'])):
        span=info.get('stop',count/FPS)
        start=info['start']
        if start<0 or start+span>src['duration']+.15:raise ValueError('Excerpt would leave recorded bounds')
        cmd+=['-ss',f'{start:.5f}','-threads','1','-t',f'{span:.5f}','-i',str(src['path'])]
        filters.append(f'[{i}:v]setpts=PTS-STARTPTS,setsar=1,fps={FPS},tpad=stop_mode=clone:stop_duration={count/FPS+.2},split=2[a{i}][b{i}]')
        for srcname,key,h in [('a','field',416),('b','detail',352)]:
            box=':'.join(map(str,info[key]))
            filters.append(f'[{srcname}{i}]crop={box},scale={UNIT}:{h}:flags=lanczos,setsar=1,format=yuv420p[{key}{i}]')
    cmd+=['-threads','1','-f','concat','-safe','1','-i',str(tmp/'band.ffconcat')]
    filters.extend([f'[3:v]fps={FPS},setsar=1,format=yuv420p,split=3[top][mid][bot]',
        '[top]crop=1920:74:0:0[head]','[mid]crop=1920:68:0:74[line]','[bot]crop=1920:170:0:142[tail]',
        '[head][field0][field1][field2][line][detail0][detail1][detail2][tail]xstack=inputs=9:layout=0_0|12_74|648_74|1284_74|0_490|12_558|648_558|1284_558|0_910:fill=0x14251e:shortest=1[out]'])
    path=tmp/f'segment{index}.mp4'
    cmd+=['-filter_complex',';'.join(filters),'-map','[out]','-an','-frames:v',str(count),
          '-c:v','libx264','-threads','2','-preset','veryfast','-crf','18','-pix_fmt','yuv420p','-g',str(FPS*3),str(path)]
    subprocess.run(cmd,check=True)
    if int(probe(path)['streams'][0]['nb_frames'])!=count:raise ValueError('Missing frames from comparison')
    return path.name

def compare(paths,out):
    if len(paths)!=3:raise ValueError('Pass one live result directory for each of A, B and C')
    sources=sorted([video_source(p.resolve()) for p in paths],key=lambda s:s['edition'])
    if [s['edition'] for s in sources]!=list('abc'):raise ValueError('Need exactly A, B and C')
    parts=build_scenes(sources)
    out.mkdir(exist_ok=True,parents=True)
    with tempfile.TemporaryDirectory(dir=out,prefix='.reel-') as scratch:
        tmp=Path(scratch)
        lines=['ffconcat version 1.0']
        timeline=[]
        position=0
        with wave.open(str(tmp/'shared.wav'),'wb') as track:
            track.setparams((1,2,RATE,0,'NONE','not compressed'))
            for i,part in enumerate(parts):
                print(f"Scene {i+1}/{len(parts)}   {part['heading']}",flush=True)
                lines.append('file '+compare_segment(tmp,i,sources,part))
                samples=part['frames']*(RATE//FPS)
                data=array.array('h',[0])*samples
                if 'pcm' in part:
                    offset=round(part['pad']*RATE)
                    pcm=part['pcm']
                    first=max(0,-offset)
                    last=min(len(pcm),samples-offset)
                    data[offset+first:offset+last]=pcm[first:last]
                track.writeframesraw(data.tobytes())
                timeline.append({'start':position/FPS,'title':part['heading'],'seconds':part['frames']/FPS,'turn':part['turn'],
                                 'speechEnd':part.get('lead'),'panels':part['details']})
                position+=part['frames']
        (tmp/'edit.ffconcat').write_text('\n'.join(lines)+'\n')
        cmd=['ffmpeg','-v','error','-nostdin','-y','-f','concat','-safe','1','-i',str(tmp/'edit.ffconcat'),
             '-i',str(tmp/'shared.wav'),'-map','0:v','-map','1:a','-c:v','copy','-c:a','aac','-b:a','112k',
             '-metadata','title=PRESENT · Three live desks · Matched synthetic speech','-movflags','+faststart',str(tmp/'run.mp4')]
        subprocess.run(cmd,check=True)
        info=probe(tmp/'run.mp4')
        if [s['codec_name'] for s in info['streams']]!=['h264','aac']:raise ValueError('Unexpected video format')
        if any(abs(float(s['duration'])-position/FPS)>.14 for s in info['streams']):raise ValueError('Comparison duration mismatch')
        meta={'probe':info,'bytes':(tmp/'run.mp4').stat().st_size,'fps':FPS,'timeline':timeline,
              'sourceFolders':[s['path'].parent.name for s in sources],
              'method':'Voice excerpts align on the last microphone sample. Camera excerpts align on their scene markers. Held panels stop on their observed end frame. One shared synthetic input track.'}
        (tmp/'video.json').write_text(json.dumps(meta,indent=2)+'\n')
        for name in ('video.json','run.mp4'):os.replace(tmp/name,out/name)
        print(out/'run.mp4',round(position/FPS,2),'s',meta['bytes'],'bytes',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run',nargs='+',type=Path)
    parser.add_argument('--out',type=Path,help='Override the output folder')
    parser.add_argument('--compare',action='store_true',help='Compare three raw captures, A through C')
    args=parser.parse_args()
    if args.compare:compare(args.run,args.out or BASE/'runs/comparison')
    else:
        if args.out and len(args.run)>1:parser.error('--out requires a single capture')
        for folder in args.run:render(folder,args.out)
