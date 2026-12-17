import json,subprocess,wave,array,math,os
from pathlib import Path
source=Path('proof')
rows=list(map(json.loads,(source/'rows.jsonl').read_text().splitlines()))
start=json.loads((source/'start.json').read_text())
t0=start['start']
video=next(source.glob('*.webm'))
end=json.loads((source/'end.json').read_text())
duration=float(subprocess.check_output(['ffprobe','-v','error','-select_streams','v:0','-show_entries','packet=pts_time','-of','csv=p=0',str(video)]).decode().strip().splitlines()[-1])+0.04
gap=(start['start']-start['recordTime'])/1000
print('duration',duration,'trim',gap,flush=True)
def code(t):
 ms=round(t*1000);return '%02d:%02d:%02d,%03d'%(ms//3600000,ms//60000%60,ms//1000%60,ms%1000)
srt=[];clips=0
with wave.open('mix.wav','wb') as out:
 out.setparams((1,2,48000,0,'NONE','not compressed'))
 for j,row in enumerate(rows):
  s,i,k,info,*other=row['step']
  title=(other[0] if k=='check' else info+' → '+other[0] if k=='status' else info)
  if k=='linear':title='Look up and share the Linear issues'
  at=(row['begin']-t0)/1000
  if row.get('spoken'):
   clips+=1
   with wave.open('audio/'+str(s)+'.wav','rb') as audio:
    assert audio.getframerate()==48000
    target=max(0,round((row['spoken']['firstAudible']-t0-200)*48))
    while out.tell()<target:out.writeframesraw(bytes(min(480000,target-out.tell())*2))
    out.writeframesraw(audio.readframes(audio.getnframes()))
  srt.append(str(j+1)+'\n'+code(at)+' --> '+code(min(1199.9,at+13))+'\n'+row['actor']+'  /  '+k+'   ·   '+title.replace('\n',' ')+'\n')
 while out.tell()<1200*48000:out.writeframesraw(bytes(2*min(480000,1200*48000-out.tell())))
Path('report/actions.srt').write_text('\n'.join(srt))
print('synthetic speech clips',clips,flush=True)
args=['ffmpeg','-nostdin','-hide_banner','-v','warning','-y','-i',str(video),'-i','mix.wav','-i','report/actions.srt','-map','0:v:0','-map','1:a:0','-map','2:s:0','-vf',f'trim=start={gap},setpts=(PTS-STARTPTS)*{1200/(duration-gap)},fps=8,tpad=stop_mode=clone:stop_duration=2','-threads','2','-c:v','libx264','-crf','22','-preset','veryfast','-pix_fmt','yuv420p','-c:a','aac','-b:a','80k','-c:s','mov_text','-metadata:s:s:0','language=eng','-disposition:s:0','default','-movflags','+faststart','-t','1200','report/standup.mp4']
subprocess.run(args,check=True)
