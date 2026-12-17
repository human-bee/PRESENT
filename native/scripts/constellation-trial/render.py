#!/usr/bin/env python3
"""Render a dated PRESENT capture at its original speed, offline.

    python3 render.py runs/live-d
    python3 render.py --compare ../../studio/bench/runs/live-{a,b,c} runs/live-d

The comparison overlays event labels around full native viewports. For the single replay
only the lower margin is drawn. Measurements are from the recorded events,
never inferred from pixels or captions. Inputs are unmodified.
"""
import argparse, array, base64, hashlib, json, math, os, subprocess, tempfile, wave
from functools import lru_cache
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

BASE=Path(__file__).resolve().parent
INPUTS=Path(os.environ.get("PRESENT_BENCH_AUDIO", BASE/"audio"))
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
        clip=INPUTS/Path(s['file']).name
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
    d.text((102,76),DESIGNS.get(ed,tool.title()),font=font('book',26 if ed in ('b','d') else 32),fill=paper,anchor='lm')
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

DESIGNS={'a':'The floor','b':'Open gallery','c':'The record','d':'Constellation'}

def shot_text(run,shot,now):
    """Only describe a camera cut backed by a real trace."""
    key=shot.get("shot") or ""
    scene=next((s for s in run.get("scenes",[]) if s.get('shot')==key and s['at']==shot['at']),{})
    if key in EXTENSIONS and now-shot['at']<1000*(EXTENSIONS[key][2]+.8):
        title,detail,_=EXTENSIONS[key]
        if scene.get('visible') is False:
            detail='The recorder could not confirm the target was visible.'
        return title.upper(),detail
    if run.get('edition')=='d':
        if key in ('orbit-ready','constellation-ready','desk-ready','initial','overview'):
            return 'CONSTELLATION',run['question']
        if key in ('desk-researching','research-loading'):
            return 'RESEARCH','PRESENT is looking for public evidence.'
        if key in ('desk-final','constellation-final','orbit-final','final') and now-shot['at']<3200:
            return 'FINAL CANVAS',run['question']
        if key=='host-question':
            return 'HOST QUESTION','Check that the host’s question is separate from the argument list.'
        return None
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
    shots=sorted([*run.get('cuts',[]), *[dict(sc,kind='canvas') for sc in run.get('scenes',[]) if sc.get('shot') in EXTENSIONS]],key=lambda p:p['at'])
    for w in waves:
        cut(sec(w['at']));cut(sec(w['end']))
    for shot in shots:
        cut(sec(shot['at']))
        if shot.get('shot') in EXTENSIONS:cut(sec(shot['at'])+EXTENSIONS[shot['shot']][2]+.8)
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
                tail=('View','Desk' if lastshot.get('kind')=='desk' else 'Canvas'),('Turn',str(n) if n else 'Setup')
                return n,prefix+title,detail,*tail,'normal'
        if not curr:
            if seen('voiceStart'):
                return 0,'SHARED MICROPHONE','Host and guest dialogue is adapted from POLITICO.\nProducer lines were added to test the room controls.',*studio,'normal'
            if human.get('at') and sec(human['at'])<=t:
                return 0,'SIMULATED AUDIENCE',human['action'],('Input','Controls'),('View','Canvas'),'normal'
            return 0,'POLITICO ADAPTATION    ·    SYNTHETIC VOICES',run['question'],('Input','Speech'),('View','Canvas'),'normal'
        if not active:
            wave=next((w for w in reversed(waves) if sec(w['at'])<=t and w['n']==n),None)
            if lastshot.get('kind')=='research' and run.get('edition')!='d':
                counts=(run.get('research') or {}).get('counts',{})
                if lastshot.get('shot')=='research-loading':
                    return n,'SOURCE CHECK    ·    IN PROGRESS','The room is looking for sources for a claim.',('View','Research'),('State','Loading'),'normal'
                if lastshot.get('shot')=='research-error':
                    return n,'SOURCE CHECK','The research panel reported an error.',('View','Research'),('State','Error'),'miss'
                if seen('fullBriefAt'):label='READING THE BRIEF'
                else:label='RESEARCH ON THE CANVAS'
                if lastshot.get('shot')=='research-final' and counts:
                    return n,label,'Compare the reporting with the primary documents.',('Primary',str(counts['primary'])),('News',str(counts['news'])),'normal'
                return n,label,'The research panel is open.',('View','Research'),('Turn',str(n)),'normal'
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
    if run.get('status')!='complete' or not run['steps']:raise ValueError('Need a completed capture')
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

def video_source(path):
    r=json.loads((path/'result.json').read_text())
    if r.get('status')!='complete':raise ValueError(f'{path.name} is not a complete live run')
    src=path/'raw.webm'
    duration,frame=length(src)
    if (frame['width'],frame['height'])!=(1440,960):raise ValueError('Expected 1440 × 960')
    start=r['videoEnd']-duration*1000
    if abs(start-r['recordTime'])>4000:raise ValueError(f'Timing drift in {path}')
    return {'run':r,'path':src,'epoch':start,'edition':r['edition'],'duration':duration}

# A source panel is an entire viewport. A 2x2 view is half resolution in
# each direction. D close-ups retain all 1440x960 input pixels.
BG='#112e28'
INK='#f9f7ec'
MUTED='#b4ccc1'
LIME='#d8f677'
PEACH='#ffac89'
LINE='#42635a'
EXTENSIONS={
    'timer-open':('Timer in focus','The operator opens the small clock to access its controls.',3.0),
    'timer-mini':('Compact clock','The timer returns to a smaller shape on the same board.',1.4),
    'argument-detail':('Argument in focus','Inspect the speaker’s words, the implication and what would test it.',4.0),
    'diagram-open':('Visual comparison','Inspect the two reporting timelines in their own canvas shape.',3.5),
    'source-detail':('Source in focus','Inspect an excerpt and its link to the original document.',4.0),
    'moved':('Move a shape','The operator moves an individual component on the shared board.',1.8),
}

def speech_segment(sources,n):
    rows=[next(s for s in src['run']['steps'] if s['n']==n) for src in sources]
    if len({(s['text'],s['sha256']) for s in rows})!=1:
        raise ValueError(f'Speech does not match at turn {n}')
    step=rows[0]
    wav=INPUTS/Path(step['file']).name
    if hashlib.sha256(wav.read_bytes()).hexdigest()!=step['sha256']:
        raise ValueError(f'Input audio changed at turn {n}')
    with wave.open(str(wav),'rb') as f:
        if (f.getframerate(),f.getnchannels(),f.getsampwidth())!=(RATE,1,2):
            raise ValueError('Expected mono 24kHz PCM16 WAV')
        pcm=array.array('h',f.readframes(f.getnframes()))
    # Keep the last spoken word and result timings aligned. A shorter run
    # holds its actual last frame rather than slipping into the next turn.
    lead=max((s['lastAudible']-s['firstAudible'])/1000 for s in rows)+.23
    after=max((s['end']-s['lastAudible'])/1000 for s in rows)
    tail=1.26 if len(sources)>1 else .03
    count=math.ceil(FPS*(lead+after+tail))
    pad=lead-((step['lastAudible']-step['firstAudible'])/1000)-edge(pcm)/RATE
    heading={9:'The question',10:'The answer',12:'A rebuttal'}[n]
    details=[]
    for s,src in zip(rows,sources):
        start=(s['lastAudible']-src['epoch'])/1000-lead
        check=(s['end']-s['lastAudible'])/1000+lead
        details.append(dict(edition=src['edition'],start=start,stop=check,
                            ms=s['ms'].get('both'),passed=s['passed'],number=n))
    return dict(turn=n,heading=heading,details=details,frames=count,lead=lead,
                say=step['text'],role=step['speaker'],pad=pad,pcm=pcm)

def detail_segment(src,key):
    run=src['run']
    scene=next((s for s in run.get('scenes',[]) if s.get('shot')==key),None)
    if scene is None:
        print(f'Skipping uncaptured scene {key}',flush=True)
        return
    title,message,hold=EXTENSIONS[key]
    before=.97 if key=='moved' else .70
    start=(scene['at']-src['epoch'])/1000-before
    count=int(FPS*min(src['duration']-start-.05,before+hold-.12))
    if count<8:return
    if scene.get('visible') is False:
        message='Inspect the actual recorded view. The target was not confirmed visible.'
    return dict(turn=None,heading=title,details=[dict(edition='d',start=start,shot=key)],
                frames=count,say=message,role='Operator action')

def vote_segment(src):
    run=src['run']
    wave=next((w for w in run['audience'] if w['n']==12),None)
    if not wave:return
    earlier=next((w for w in run['audience'] if w['n']==8),{})
    lead=.58
    start=(wave['at']-src['epoch'])/1000-lead
    delay=(wave['end']-wave['at'])/1000
    count=int(FPS*min(src['duration']-start-.12,lead+delay+3.4))
    if count<8:return
    return dict(turn=None,heading='The third vote',details=[dict(edition='d',start=start,
                tally=wave.get('counts'),before=earlier.get('counts'),passed=wave['passed'])],frames=count,
                say='Watch the poll and the side shares on individual arguments. Judge points stay separate.',
                role='Simulated audience',result=lead+delay)

def build_scenes(sources):
    d=sources[-1]
    # Check the entire common audio fixture before claiming A/B/C/D alignment.
    keys=[[(s['n'],s['sha256']) for s in src['run']['steps']] for src in sources]
    if len(keys[0])!=14 or any(k!=keys[0] for k in keys):
        raise ValueError('14 audio inputs must match across the four branches')
    parts=[speech_segment(sources,9),speech_segment(sources,10)]
    parts.extend(detail_segment(d,key) for key in ['argument-detail','timer-open','timer-mini','moved'])
    parts.extend([speech_segment([d],12),vote_segment(d)])
    parts.extend(detail_segment(d,key) for key in ['diagram-open','source-detail'])
    # The native movement in D may be longer than the audio comparison.
    # Keep the actual timestamps for every source excerpt in the delivery.
    return [p for p in parts if p]

def wrapped(text,face,width):
    rows=[]
    for word in text.split():
        if rows and face.getlength(rows[-1]+' '+word)<=width:
            rows[-1]+=' '+word
        else:rows.append(word)
    return rows

def messages(part,second):
    lead=part.get('lead',0)
    states=[]
    for r in part['details']:
        tone=MUTED
        text=''
        if part['turn']:
            held=second>=r['stop'] and len(part['details'])>1
            if held and not r['passed']:
                text='Miss  ·  held'
                tone=PEACH
            elif r['ms'] is not None and second>=lead+r['ms']/1000:
                text=latency(r['ms'])+('  ·  held' if held else '  ·  both browsers')
                tone=LIME
            elif second>=lead:text='Checking'
            else:text='Listening'
        elif 'tally' in r:
            if second<part['result']:text='Voting'
            else:text='Ballots received' if r['passed'] else 'Check the tally'
        else:text='Replay'
        states.append((r['edition'],text,tone))
    # The narrative column follows the audio. Preserve the actual spoken words
    # here, including proper names mistranscribed by the app on screen.
    words=wrapped(part['say'],font('medium',30),373)
    if len(words)>9 and lead:
        # Prefer complete sentences in the two dialogue pages. Fall back to
        # bounded runs of lines if no natural break fits on both pages.
        text=part['say']
        candidates=[]
        for i,c in enumerate(text[:-1]):
            if c not in '.?!' or not text[i+1].isspace():continue
            split=(wrapped(text[:i+1],font('medium',30),373),wrapped(text[i+1:],font('medium',30),373))
            if max(map(len,split))<=9:candidates.append((abs(.5-(i+1)/len(text)),(i+1)/len(text),split))
        if candidates:
            _,fraction,pages=min(candidates)
            words=pages[int(second>=fraction*lead)]
        else:
            pages=math.ceil(len(words)/8)
            per=math.ceil(len(words)/pages)
            k=min(pages-1,int(second*pages/lead))
            words=words[k*per:(k+1)*per]
    return tuple(states),tuple(words),bool('result' in part and second>=part['result'])

def band(part,state,order,total):
    img=Image.new('RGB',(1920,1080),BG)
    d=ImageDraw.Draw(img)
    labels,body,show_tally=state
    grid=len(labels)==4
    for i,(ed,text,tone) in enumerate(labels):
        x=12+(i%2)*732
        y=27+(i//2)*538 if grid else 30
        w=720 if grid else 1440
        d.ellipse((x+4,y-18,x+40,y+18),fill=LIME if ed=='d' else INK)
        d.text((x+22,y+1),ed.upper(),font=font('bold',20),anchor='mm',fill=BG)
        d.text((x+54,y),DESIGNS[ed],font=font('book',33),anchor='lm',fill=INK)
        d.text((x+w-7,y),text,font=font('bold',22),anchor='rm',fill=tone)
    if not grid:
        d.text((15,1050),'D    /    CONSTELLATION',font=font('bold',18),fill=MUTED,anchor='lm')
        d.text((1450,1050),'Full viewport     ·     Recorded separately',font=font('medium',20),fill=MUTED,anchor='rm')
    x=1506
    d.line((1482,24,1482,1056),fill=LINE,width=2)
    d.text((x,52),'PRESENT    /    04',font=font('bold',20),fill=LIME,anchor='lm')
    d.text((1889,52),f'{order:02d}   /   {total:02d}',font=font('medium',19),fill=INK,anchor='rm')
    for i in range(total):
        d.rectangle((x+int(i*384/total),93,x+int((i+1)*384/total)-6,97),fill=LIME if i<order else LINE)
    slug='TURN  '+str(part['turn']).zfill(2) if part['turn'] else 'CANVAS'
    d.text((x,175),slug,font=font('bold',20),fill=MUTED,anchor='lm')
    face=font('book',59)
    if face.getlength(part['heading'])>380:
        face=font('book',int(59*380/face.getlength(part['heading'])))
    d.text((x,241),part['heading'],font=face,fill=INK,anchor='lm')
    role=part['role'].upper()+('    ·    SYNTHETIC VOICE' if part['turn'] else '')
    d.text((x,342),role,font=font('bold',19),fill=LIME,anchor='lm')
    if len(body)>9:raise ValueError('Caption overflows the sidebar')
    for i,line in enumerate(body):
        d.text((x,402+i*40),line,font=font('medium',30),fill=INK,anchor='lm')
    if 'result' in part and labels:
        votes=part['details'][0]
        tally=votes['tally'] if show_tally else votes.get('before')
        if tally and sum(tally)>0:
            subtitle='RECORDED VOTE' if show_tally else 'PREVIOUS VOTE'
            d.text((x,607),subtitle,font=font('bold',17),fill=LIME,anchor='lm')
            d.text((1886,607),str(sum(tally))+' BALLOTS',font=font('bold',17),fill=MUTED,anchor='rm')
            for i,(label,v) in enumerate(zip(['Require disclosure','Voluntary','Undecided'],tally)):
                y=647+46*i
                d.text((x,y),label,font=font('medium',23),fill=MUTED,anchor='lm')
                d.text((1784,y),str(v),font=font('bold',24),fill=INK,anchor='rm')
                d.text((1886,y),f'{100*v/sum(tally):.1f}%',font=font('bold',24),fill=INK,anchor='rm')
                d.rectangle([x,y+19,1886,y+21],fill=LINE)
                if v:d.rectangle([x,y+19,x+round((1886-x)*v/sum(tally)),y+21],fill=[LIME,PEACH,MUTED][i])
    d.line((x,791,1886,791),fill=LINE,width=2)
    if grid:
        info='We replayed the same audio in four rooms. Times run from the last word to matching frames in both browsers.'
    elif part['turn']:
        info='The agent listens in real time. Next, watch the audience vote.'
    elif 'result' in part:
        info='Each percentage tracks votes for a side. It does not rate a claim’s accuracy.'
    else:
        info='The operator controls the view. The agent handles the analysis and research.'
    for i,line in enumerate(wrapped(info,font('regular',23),375)):
        d.text((x,847+i*31),line,font=font('regular',23),fill=MUTED,anchor='lm')
    d.text((x,1038),'POLITICO    /    ADAPTED EXCERPT',font=font('bold',17),fill=MUTED,anchor='lm')
    return img

def compare_segment(tmp,index,sources,part,total):
    count=part['frames']
    marks=[]
    for k in range(count):
        state=messages(part,k/FPS)
        if not marks or marks[-1][1]!=state:marks.append((k,state))
    data=['ffconcat version 1.0']
    for i,(at,mark) in enumerate(marks):
        last=marks[i+1][0] if i+1<len(marks) else count+4
        filename=f'{index}-{i}.png'
        band(part,mark,index+1,total).save(tmp/filename,compress_level=1)
        data.extend(['file '+filename,f'duration {(last-at)/FPS:.6f}'])
    data.append('file '+filename)
    (tmp/'band.ffconcat').write_text('\n'.join(data)+'\n')
    cmd=['ffmpeg','-nostdin','-v','error','-y','-filter_complex_threads','1']
    filters=[]
    n=len(part['details'])
    for i,info in enumerate(part['details']):
        src=next(s for s in sources if s['edition']==info['edition'])
        span=info.get('stop',count/FPS)
        start=info['start']
        if start<0 or start+span>src['duration']+.15:raise ValueError('Excerpt would leave recorded bounds')
        cmd+=['-ss',f'{start:.5f}','-threads','1','-t',f'{span:.5f}','-i',str(src['path'])]
        scale='scale=720:480:flags=lanczos,' if n==4 else ''
        filters.append(f'[{i}:v]setpts=PTS-STARTPTS,setsar=1,fps={FPS},tpad=stop_mode=clone:stop_duration={count/FPS+.2},{scale}format=yuv420p[room{i}]')
    cmd+=['-threads','1','-f','concat','-safe','1','-i',str(tmp/'band.ffconcat')]
    filters.append(f'[{n}:v]fps={FPS},setsar=1,format=yuv420p[base]')
    for i in range(n):
        x=12+(i%2)*732
        y=54+(i//2)*538 if n==4 else 60
        a='base' if i==0 else 'ov'+str(i-1)
        b='out' if i==n-1 else 'ov'+str(i)
        filters.append(f'[{a}][room{i}]overlay=x={x}:y={y}:shortest=1[{b}]')
    path=tmp/f'segment{index}.mp4'
    cmd+=['-filter_complex',';'.join(filters),'-map','[out]','-an','-frames:v',str(count),
          '-c:v','libx264','-threads','2','-preset','veryfast','-crf','18','-pix_fmt','yuv420p','-g',str(FPS*3),str(path)]
    subprocess.run(cmd,check=True)
    if int(probe(path)['streams'][0]['nb_frames'])!=count:raise ValueError('Missing frames from comparison')
    return path.name

def compare(paths,out):
    if len(paths)!=4:raise ValueError('Pass one live result directory for each of A, B, C and D')
    sources=sorted([video_source(p.resolve()) for p in paths],key=lambda s:s['edition'])
    if [s['edition'] for s in sources]!=list('abcd'):raise ValueError('Need exactly A, B, C and D')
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
                lines.append('file '+compare_segment(tmp,i,sources,part,len(parts)))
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
             '-metadata','title=PRESENT · Four live desks · Matched synthetic speech','-movflags','+faststart',str(tmp/'run.mp4')]
        subprocess.run(cmd,check=True)
        info=probe(tmp/'run.mp4')
        if [s['codec_name'] for s in info['streams']]!=['h264','aac']:raise ValueError('Unexpected video format')
        if any(abs(float(s['duration'])-position/FPS)>.14 for s in info['streams']):raise ValueError('Comparison duration mismatch')
        meta={'probe':info,'bytes':(tmp/'run.mp4').stat().st_size,'fps':FPS,'timeline':timeline,
              'sourceFolders':[s['path'].parent.name for s in sources],
              'method':'Voice excerpts align on the last microphone sample. The four replays show the full raw viewport at half resolution. D solo shots show native resolution, starting just before each camera marker. Held panels stop on their observed end frame. Synthetic input track.'}
        (tmp/'video.json').write_text(json.dumps(meta,indent=2)+'\n')
        for name in ('video.json','run.mp4'):os.replace(tmp/name,out/name)
        print(out/'run.mp4',round(position/FPS,2),'s',meta['bytes'],'bytes',flush=True)

if __name__=='__main__':
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('run',nargs='+',type=Path)
    parser.add_argument('--out',type=Path,help='Override the output folder')
    parser.add_argument('--compare',action='store_true',help='Compare three raw captures, A through D')
    args=parser.parse_args()
    if args.compare:compare(args.run,args.out or BASE/'runs/comparison')
    else:
        if args.out and len(args.run)>1:parser.error('--out requires a single capture')
        for folder in args.run:render(folder,args.out)
