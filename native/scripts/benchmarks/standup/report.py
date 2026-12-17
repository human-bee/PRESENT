from pathlib import Path
import json,math,csv,html,statistics,sys,datetime
root=Path('proof')
get=lambda p: json.loads((root/p).read_text())
start=get('start.json')
end=get('end.json') if (root/'end.json').exists() else None
details=get('meeting.json')
events=[json.loads(x.split('PROBE ')[-1]) for x in (root/'server.log').read_text().splitlines() if x.startswith('PROBE ')]
raw=[json.loads(line) for line in (root/'rows.jsonl').read_text().splitlines() if line.strip()]
names=start['names'];t0=start['start']
room=json.loads(Path('room/tldraw/'+details['roomId']+'.json').read_text())
shapes={doc['state']['id']:doc['state'] for doc in room['documents'] if doc['state']['typeName']=='shape'}
def first(rows,query,reverse=False):
 return next((v for v in (reversed(rows) if reverse else rows) if query(v)),{})
def m(a,b):
 return round(a-b,1) if isinstance(a,(int,float)) and isinstance(b,(int,float)) else None
def percentile(values,p):
 values=sorted(v for v in values if v!=None)
 if not values:return None
 return round(statistics.median(values) if p==50 else values[math.ceil(len(values)*p/100)-1],1)
def ratio(events):
 return [len([b for b in p['peers'][0] if b>0]) if p['peers'] else 0 for p in events]
def timecode(s):return f'{int(s//60):02d}:{int(s%60):02d}'
rows=[];calls=[]
for item in raw:
 s,i,k,t,arg,b=(item['step']+[None]*3)[:6]
 local=item['events'][i]
 voice=k=='voice'
 anchor=item.get('input',item['begin'])
 tbase=item.get('lookup',anchor)
 audio=item.get('spoken') or {}
 getevent=lambda name,last=False:first(local,lambda e:e['what']==name,last)
 def at(name,last=False):return getevent(name,last).get('at')
 newids=[sh['id'] for sh in item['after'] if sh['id'] not in [v['id'] for v in item['before']]]
 def chosen(v):
  if newids:return v.get('id') in newids
  if voice:return v.get('sub')=='timer'
  return True
 store=first(local,lambda e:e['what']=='store' and chosen(e))
 target=store.get('id')
 frames=[first(es,lambda e:e['what']=='frame' and e['id']==target) for es in item['events']]
 stores=[first(es,lambda e:e['what']=='store' and e['id']==target) for es in item['events']]
 seen=[(dom or {}).get('render') for dom in item['dom']] if 'dom' in item else [v.get('at') for v in frames]
 peer=[v for a,v in enumerate(seen) if i!=a and v is not None]
 slow=max(peer) if len(peer)==3 else None
 earliest=min(peer) if peer else None
 last=max(seen) if all(seen) else None
 commit=first(events,lambda e:target and anchor-1<=e['at']<=item['ended'] and target in e.get('ids',[])).get('at')
 active=[e for e in local if e['what']=='function']
 outputs=[e for e in local if e['what']=='tool-return']
 for n,call in enumerate(active):
  req=first(local,lambda e:e['what']=='http-send' and e.get('id')==call.get('id'))
  res=first(local,lambda e:e['what']=='http-response' and e.get('id')==call.get('id'))
  reply=first(outputs,lambda e:e.get('id')==call.get('id'))
  calls.append(dict(step=s,index=n+1,who=names[i],action=call.get('action'),tool=req.get('tool'),chosen_ms=m(call['at'],anchor),http_start_ms=m(req.get('at'),anchor),http_response_ms=m(res.get('at'),anchor),returned_ms=m(reply.get('at'),anchor),status=res.get('code'),failed=reply.get('failed')))
 reqs=[e for e in local if e['what']=='http-send' and e.get('route','').endswith(('/tool','/operation','/call','/create','/launch'))]
 write=first(reqs,lambda e:commit is not None and e['at']<=commit+1,True)
 tool=first(active,lambda e:e.get('id')==write.get('id'))
 ret=first(outputs,lambda e:e.get('id')==write.get('id'))
 server=first(events,lambda e:write and e.get('path')==write.get('route') and write['at']-2<=e['at']<=item['ended'])
 res=first(local,lambda e:e['what']=='http-response' and e.get('key')==write.get('key'))
 delay=at('session.delegation.created')
 intent=t
 if k=='check':intent=arg+(' · blocked by '+b if b else '')
 if k=='status':intent=t+' → '+arg
 if k=='task':intent=t+' · '+arg
 if k=='linear':intent='Look up “'+t+'” in Linear and share '+str(item.get('count','?'))+' issues'
 if k=='add':intent='Add '+t
 wanted=next((v for v in item['after'] if v['id']==target),{})
 rendered=shapes.get(target,{});props=rendered.get('props',{})
 def strings(r):
  if isinstance(r,dict):return str(r.get('text',''))+''.join(map(strings,r.get('content',[])))
  return ''
 actual=strings(props.get('richText',{})).strip()
 status='synced' if last is not None else 'unconfirmed'
 if voice:
  if arg in ('note','text'):
   literal=t.split('saying ')[-1].split(' beside the sketch')[0].strip().rstrip('.')
   if actual.lower().strip(' .')!=literal.lower():status='wording' if actual else 'unconfirmed'
  if arg in ('rectangle','ellipse') and wanted.get('sub')!=arg:status='wrong shape'
  if arg in ('start','pause') and wanted.get('sub')!='timer':status='wrong timer'
  if len(newids)>1:status='extra objects'
 if k in ('filter','overview','reload'):status='local' if item.get('localEnd') else 'unconfirmed'
 if item.get('error'):status='error'
 row={'step':s,'minute':timecode(s),'person':names[i],'kind':k,'request':intent,'status':status,'elapsed_s':round((tbase-t0)/1000,2),
      'mode':'speech end' if voice else 'first pointer down' if k=='draw' else 'lookup submit' if k=='linear' else 'UI action',
      'voice_connect_ms':m(item.get('ready'),item.get('cold')),'speech_ms':m(audio.get('lastAudible'),audio.get('firstAudible')),
      'caption_first_ms':m(at('caption'),anchor),'caption_last_ms':m(at('caption',True),anchor),'delegation_ms':m(delay,anchor),
      'planner_ms':m(at('response.created'),anchor),'first_choice_ms':m(at('function'),anchor),'write_choice_ms':m(tool.get('at'),anchor),
      'delegate_to_write_ms':m(tool.get('at'),delay),'http_request_ms':m(write.get('at'),anchor),
      'server_received_ms':m(server.get('at'),anchor),'commit_ms':m(commit,anchor),'server_finish_ms':m(server.get('end'),anchor),
      'http_response_ms':m(res.get('at'),anchor),'tool_return_ms':m(ret.get('at'),anchor),
      'write_roundtrip_ms':m(res.get('at'),write.get('at')),'first_result_ms':m(at('tool-return'),anchor),
      'tool_sequence':' → '.join(str(e.get('action','?')) for e in active),
      'actor_store_ms':m(store.get('at'),anchor),'actor_render_ms':m(seen[i] or item.get('localEnd'),anchor),
      'first_peer_render_ms':m(earliest,anchor),'slowest_peer_render_ms':m(slow,anchor),
      'all_render_ms':m(last,anchor),'end_to_end_ms':m(last or item.get('localEnd'),tbase),
      'speech_start_to_all_ms':m(last,audio.get('firstAudible')) if voice else None,
      'lookup_server_response_ms':m(item.get('lookupResponse'),item.get('lookup')),'lookup_private_ms':m(item.get('lookupVisible'),item.get('lookup')),
      'draw_duration_ms':m(item.get('release'),anchor),'frames_in_view':sum(1 for e in frames if e.get('inView')) if target else None,
      'dictation':actual if voice else '', 'error':item.get('error','')[:100]}
 for a,n in enumerate(names):
  row[n+'_store_ms']=m(stores[a].get('at'),anchor)
  row[n+'_render_ms']=m(seen[a],anchor)
 rows.append(row)
out=Path('report')
def save(file,ar):
 if ar:
  with open(out/file,'w',newline='') as f:
   w=csv.DictWriter(f,fieldnames=list(ar[0]));w.writeheader();w.writerows(ar)
save('steps.csv',rows);save('tool-calls.csv',calls)
def stats(sel,key='end_to_end_ms'):
 values=[r[key] for r in sel if r[key] is not None]
 return dict(n=len(values),median=percentile(values,50),p95=percentile(values,95),max=max(values) if values else None)
v=[r for r in rows if r['kind']=='voice']
touch=[r for r in rows if r['kind'] in ('task','check','summary','decision','status')]
summary={'run_s':round(end['durationMs']/1000,2) if end else None,'steps':len(rows),'voice':stats(v),'human':stats(touch),'actions':len(calls),
 'by_type':{k:stats([r for r in rows if r['kind']==k]) for k in sorted(set(r['kind'] for r in rows))},
 'voice_checkpoints':{k:stats(v,k) for k in ['voice_connect_ms','speech_ms','caption_first_ms','caption_last_ms','delegation_ms','planner_ms','first_choice_ms','write_choice_ms','delegate_to_write_ms','write_roundtrip_ms','commit_ms','actor_render_ms','slowest_peer_render_ms','all_render_ms','speech_start_to_all_ms']},
 'connections':details['calls'],'joins_ms':start['joins'],'streams':ratio(end['last'] if end else start['initial']),
 'browser_errors':len(end['errors']) if end else None,'shape_counts':[len(c['shapes']) for c in end['last']] if end else None,
 'labels':{status:len([r for r in rows if r['status']==status]) for status in set(r['status'] for r in rows)}}
(out/'summary.json').write_text(json.dumps(summary,indent=2))
(out/'data.json').write_text(json.dumps(dict(rows=rows,calls=calls,summary=summary),ensure_ascii=False,indent=2))
print(str(summary)[:225]);print(summary['labels'])
for r in rows:
 if r['kind'] in ('voice','linear') or r['status'] not in ('synced','local'):
  print(r['minute'],r['status'],r['tool_sequence'],r['delegation_ms'],r['commit_ms'],r['end_to_end_ms'],r['frames_in_view'],r['dictation'][:57])
