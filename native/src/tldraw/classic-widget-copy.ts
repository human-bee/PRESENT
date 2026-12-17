import type { JsonObject } from '@tldraw/utils';
import type { RoomObject } from '../../shared/room';
import { dueDateSchema, taskPrioritySchema } from '../../shared/task-details';
import { makeVideoObject, readVideoReference } from '../../shared/video-reference';
import { createCapability } from '../widgets/packs';
import { PACK_STATE_BYTES } from '../widgets/packs/common';

// Copy recognized fields only. An archive cannot reactivate a job, app grant or stream.
export const copyLabels = {
  ActionItemTracker: 'Copy tasks to a task board',
  MeetingSummaryWidget: 'Copy to a meeting brief',
  DocumentEditor: 'Copy to a shared document',
  ContextFeeder: 'Copy excerpts to a shared document',
  CrowdPulseWidget: 'Copy questions to Audience Q&A',
  CardWidget: 'Copy cards to a shared deck',
  DiceWidget: 'Add a shared dice table',
  YoutubeEmbed: 'Add the video to the canvas',
};
export type CopyKind = keyof typeof copyLabels;
const string = (input: unknown) => typeof input === 'string' ? input : '';
const list = (input: unknown): JsonObject[] => Array.isArray(input) ? input.flatMap(item =>
  typeof item === 'string' ? [{ text: item }] : item && typeof item === 'object' && !Array.isArray(item) ? [item as JsonObject] : []) : [];

export function copyClassicWidget(kind: CopyKind, state: JsonObject, actor: string): RoomObject {
  const origin = { x: 0, y: 0 };
  if (kind === 'YoutubeEmbed') {
    const reference = readVideoReference({ capability: 'youtube', videoId: state.videoId, startSeconds: state.startTime ?? 0 });
    if (!reference) throw new Error('This archive lacks a valid video ID or start time. Add the link from the + menu.');
    return makeVideoObject(`https://youtu.be/${reference.videoId}?t=${reference.startSeconds}`, actor, origin);
  }
  const type = {
    ActionItemTracker: 'kanban', MeetingSummaryWidget: 'brief', DocumentEditor: 'document',
    ContextFeeder: 'document', CrowdPulseWidget: 'audience', CardWidget: 'cards', DiceWidget: 'dice',
  } as const;
  const widget = createCapability(type[kind], actor, origin);
  const target = widget.data.state as Record<string, unknown>;
  if (kind === 'DocumentEditor' || kind === 'ContextFeeder') {
    const content = kind === 'DocumentEditor' ? string(state.content ?? state.markdown ?? state.text)
      : list(state.documents).map(doc => [string(doc.title ?? doc.name), string(doc.text ?? doc.content)].filter(Boolean).join('\n')).filter(Boolean).join('\n\n');
    if (content.length > 6000) throw new Error('This text exceeds one shared document. Copy shorter excerpts from Original widget data.');
    target.markdown = content;
  }
  if (kind === 'ActionItemTracker') {
    const tasks = list(state.items ?? state.initialItems);
    if (tasks.length > 40) throw new Error('This archive has more than 40 tasks. The original list is still available.');
    tasks.forEach((item, index) => {
      const id = `legacy-${index}`;
      const due = dueDateSchema.safeParse(string(item.dueDate).slice(0, 10));
      const priority = taskPrioritySchema.safeParse(item.priority);
      const status = item.status === 'completed' ? 'Done' : item.status === 'blocked' ? 'Blocked' :
        item.status === 'in-progress' ? 'Doing' : 'To do';
      target[`task:${id}`] = { id, title: string(item.title ?? item.text), owner: string(item.assignee ?? item.owner),
        status, dueDate: due.success ? due.data : null, priority: priority.success ? priority.data : 'medium',
        at: widget.createdAt + index, createdBy: actor };
    });
  }
  const entries = (prefix: 'decision' | 'action' | 'question', items: unknown) => {
    list(items).forEach((item, index) => {
      const id = `legacy-${index}`;
      const text = string(item.text ?? item.title ?? item.question ?? item.description ?? item.decision);
      if (!text.trim()) return;
      target[`${prefix}:${id}`] = { id, text, at: widget.createdAt + index, createdBy: actor };
      if (prefix === 'action') target[`owner:${id}`] = string(item.owner ?? item.assignee);
    });
  };
  if (kind === 'MeetingSummaryWidget') {
    target.summary = string(state.summary ?? state.text);
    entries('decision', state.decisions);
    entries('action', state.actionItems);
  }
  if (kind === 'CrowdPulseWidget') {
    entries('question', state.questions);
    target.prompt=string(state.prompt);
    target.locked=state.status==='locked';
    list(state.scoreboard).forEach((entry,i)=>{
      const id='source-'+i;
      target['team:'+id]={id,label:string(entry.label),score:Number(entry.score)||0};
    });
    const active=list(state.questions).findIndex(item=>item.text===state.activeQuestion||item.id===state.activeQuestion);
    if(state.activeQuestion&&active>=0)target.activeQuestionId='legacy-'+active;
  }
  if (kind === 'DiceWidget') {
    if ([4,6,8,10,12,20,100].includes(Number(state.diceSides))) target['option:sides']=String(state.diceSides);
    if (Number.isInteger(state.diceCount)&&Number(state.diceCount)>0&&Number(state.diceCount)<=6)
      target['option:quantity']=String(state.diceCount);
    if (state.layoutMode==='row'||state.layoutMode==='stack')target['option:layout']=state.layoutMode;
  }
  if (kind === 'CardWidget') {
    const suits=['♠','♥','♦','♣'];
    const names=['spades','hearts','diamonds','clubs'];
    const suit=(s:unknown)=>suits[names.indexOf(string(s).toLowerCase())]??string(s);
    const allowed=Array.isArray(state.allowedSuits)?state.allowedSuits.map(suit).filter(s=>suits.includes(s)):[];
    const clamp=(value:unknown,max:number,otherwise:number)=>String(Number.isInteger(value)&&Number(value)>=1&&Number(value)<=max?value:otherwise);
    const low=clamp(state.rankMin,13,1);
    target['deck-options']={'deal-count':clamp(state.drawCount,7,1),low,high:String(Math.max(Number(low),Number(clamp(state.rankMax,13,13)))),
      ranks:state.rankStyle==='numeric'?'number':'face',layout:state.layoutMode==='row'?'row':'wrap',suits:allowed.length?allowed:suits};
    const labels=['A','2','3','4','5','6','7','8','9','10','J','Q','K'];
    for(const [index,card] of list(state.cards).entries()){
      const face=suit(card.suit);
      const rank=Number(card.rank)||labels.indexOf(string(card.rank).toUpperCase())+1;
      const id=suits.indexOf(face)+'-'+(rank-1),key='card:'+id;
      const original=target[key];
      if(original&&typeof original==='object')target[key]={...original,location:'table',faceUp:card.faceUp===true||card.isFlipped===true,drawnAt:widget.createdAt+index,drawnBy:'Classic'};
    }
  }
  if (kind === 'DiceWidget' && Array.isArray(state.values)) {
    const sides = Number(state.diceSides ?? 6);
    const values = state.values;
    if ([4, 6, 8, 10, 12, 20, 100].includes(sides) && values.length && values.length <= 6 &&
        values.every(value => typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= sides))
      target['roll:legacy'] = { id: 'legacy', actor: 'Classic', sides, values, at: widget.createdAt };
  }
  if (new TextEncoder().encode(JSON.stringify(target)).length > PACK_STATE_BYTES)
    throw new Error('This archive exceeds the editable widget size. Original widget data is still available.');
  return widget;
}
