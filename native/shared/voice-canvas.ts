import { z } from 'zod';
import { privateViewActions } from './thread-actions';
import { threadOptions } from './thread-controls';
import { viewportCorners } from './native-controls';
import { classicLibrary } from './classic-catalog';
import { CAPABILITIES } from './capabilities';
import { STARTER_TOOLS } from './starter-tools';
import { timerActions } from './timer';
import { agendaSchema, timerAgendaActions } from './timer-agenda';
import { liveInstrumentFields } from './voice-instruments';
import { batchEditSchema, voiceEditSchema, calloutsSchema, voiceColor, voiceViewCommand } from './voice-native';
import { featureRequestMode, featureRoute, codexHost } from './feature-request';

export const VOICE_CANVAS_TOOL = 'room_canvas';

export const voiceCanvasSchema = z
  .object({
    action: z.enum([
      'new_page',
      'read_selection',
      'look',
      'view',
      'pin',
      'unpin',
      'resize_pin',
      'read_room',
      'recall_room',
      'select',
      'note',
      'text',
      'shape',
      'arrow',
      'timer',
      'poll',
      'debate',
      'widget',
      'edit',
      'batch_edit',
      'undo_edit',
      'annotate',
      'remove',
      'generate_image',
      'apps',
      'add_app',
      'applet',
      'compose',
      'feature_request',
      'linear_lookup',
      'codex_app',
      'instrument',
      'task_status',
      'add_task',
      'decision',
      'flow',
      'ink',
      'workspace',
      'followup',
      'saved_request',
    ]),
    text: z.string().trim().min(1).max(3000).optional(),
    stroke: z.enum(['check', 'underline', 'circle']).optional(),
    taskStatus: z.enum(['To do', 'Doing', 'Blocked', 'Done']).optional(),
    owner: z.string().max(80).optional(),
    stages: z.array(z.string().trim().min(1).max(60)).min(2).max(5).optional(),
    instrument: z.enum(classicLibrary.map(([key]) => key)).optional(),
    app: z.string().trim().min(1).max(150).optional(),
    title: z.string().trim().min(1).max(100).optional(),
    seconds: z.number().int().min(1).max(86400).optional(),
    timerCommand: z.enum(['status', ...timerActions, ...timerAgendaActions]).optional(),
    agenda: agendaSchema.optional(),
    ...liveInstrumentFields,
    widget: z.enum([...CAPABILITIES.map((item) => item.kind), ...STARTER_TOOLS]).optional(),
    shape: z.enum(['rectangle', 'ellipse', 'triangle', 'diamond', 'star', 'cloud']).optional(),
    color: voiceColor.optional(),
    batchEdit: batchEditSchema.optional(),
    corner: z.enum(viewportCorners).optional(),
    viewCommand: voiceViewCommand.optional(),
    targetType: voiceEditSchema.shape.targetType,
    alignment: voiceEditSchema.shape.alignment,
    objectPlacement: voiceEditSchema.shape.objectPlacement,
    scale: voiceEditSchema.shape.scale,
    labelColor: voiceEditSchema.shape.labelColor,
    callouts: calloutsSchema.optional(),
    featureRoute: featureRoute.optional(),
    featureRoutes: z.array(featureRoute).min(1).max(12).optional(),
    featureMode: featureRequestMode.exclude(['queue']).or(z.literal('send_report')).optional(),
    requests: z.array(z.string().trim().min(1).max(3000)).min(1).max(12).optional(),
    direction: z.enum(['right', 'left', 'up', 'down']).optional(),
    placement: z.enum(['beside', 'below', 'sketch', 'center']).optional(),
    target: z.string().min(1).max(106).optional(),
    ids: z.array(z.string().min(1).max(106)).max(20).optional(),
    includeData: z.boolean().optional(),
    source: z.enum(['transcript', 'objects', 'events']).optional(),
    threadCommand: z
      .enum([
        ...privateViewActions,
        'inspect',
        'settings',
        'configure',
        'queueList',
        'held',
        'editHeldAt',
        'removeHeldAt',
        'spread',
        'gather',
        'link',
        'unlink',
      ])
      .optional(),
    index: z.number().int().positive().max(100000).optional(),
    settings: threadOptions.partial().optional(),
    workspaceCommand: z.enum(['browse', 'openWidget', 'linkedTurn', 'start', 'move', 'web']).optional(),
    host: codexHost.optional(),
    projectName: z.string().trim().min(1).max(100).optional(),
    noProject: z.boolean().optional(),
    share: z.boolean().optional(),
    delivery: z.enum(['prepare', 'hold', 'confirm_hold', 'choose', 'cancel', 'queue', 'steer', 'send']).optional(),
    bodySource: z.enum(['saved', 'selection', 'text', 'pending']).optional(),
    draftCommand: z.enum(['append', 'replace', 'attach', 'apply']).optional(),
    requestId: z.uuid().optional(),
    threadId: z.uuid().optional(),
    threadTitle: z.string().trim().min(1).max(180).optional(),
    useDraft: z.boolean().optional(),
    checkExpiry: z.boolean().optional(),
    newTimer: z.boolean().optional(),
    threadTurnId: z.string().max(160).optional(),
    query: z.string().max(200).optional(),
    offset: z.number().int().min(0).optional(),
    limit: z.number().int().min(1).max(10).optional(),
    contentOffset: z.number().int().min(0).optional(),
    image: z.boolean().optional(),
    referenceIds: z.array(z.string().min(1).max(106)).max(4).optional(),
    scope: z.enum(['viewport', 'selection', 'page']).optional(),
    profile: z.string().min(1).max(80).optional(),
    tool: z.string().min(1).max(100).optional(),
    input: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type RoomCall = z.infer<typeof voiceCanvasSchema>;

// The UI and voice delegate use the same local operations. The composer
// already has native scene, creation and server-backed room actions.
// Keep strict outputs small. The model returns only the fields belonging
// to its chosen action, rather than emitting dozens of null arguments.
const c = voiceCanvasSchema;
export const clientCallSchema = z.discriminatedUnion('action', [
  c
    .pick({
      threadCommand: true,
      query: true,
      target: true,
      host: true,
      threadId: true,
      threadTurnId: true,
      index: true,
      offset: true,
      text: true,
      settings: true,
    })
    .extend({ action: z.literal('look') }),
  c
    .pick({
      workspaceCommand: true,
      query: true,
      host: true,
      title: true,
      threadId: true,
      noProject: true,
      projectName: true,
      share: true,
    })
    .extend({ action: z.literal('workspace') }),
  c
    .pick({
      delivery: true,
      bodySource: true,
      requestId: true,
      threadId: true,
      threadTitle: true,
      host: true,
      text: true,
      image: true,
      query: true,
    })
    .extend({ action: z.literal('followup') }),
  c
    .pick({ draftCommand: true, requestId: true, query: true, text: true })
    .extend({ action: z.literal('saved_request') }),
  c
    .pick({
      featureMode: true,
      featureRoute: true,
      featureRoutes: true,
      requests: true,
      title: true,
      query: true,
      offset: true,
      text: true,
      useDraft: true,
      scope: true,
      image: true,
      placement: true,
      target: true,
      callouts: true,
    })
    .extend({ action: z.literal('feature_request') }),
  c.pick({ text: true, app: true }).extend({ action: z.literal('codex_app') }),
  c
    .pick({ target: true, ids: true, corner: true, targetType: true, scale: true })
    .extend({ action: z.enum(['pin', 'unpin', 'resize_pin']) }),
  c
    .pick({
      text: true,
      target: true,
      targetType: true,
      alignment: true,
      objectPlacement: true,
      scale: true,
      color: true,
      labelColor: true,
    })
    .extend({ action: z.literal('edit') }),
  c.pick({ batchEdit: true }).extend({ action: z.literal('batch_edit') }),
  c.pick({ callouts: true }).extend({ action: z.literal('annotate') }),
  c.pick({ viewCommand: true }).extend({ action: z.literal('view') }),
  z.object({ action: z.enum(['new_page', 'read_selection', 'undo_edit']) }).strict(),
]);

export const localToolGuide = [
  'Use look + threadCommand for the selected private Codex widget, including read for visibility, summary or retry. Use query, threadTurnId, one-based index, offset or settings as needed. Messages are private data. Never copy them to the canvas.',
  'workspace + workspaceCommand browses threads, opens a selected exact link as openWidget, reads a linkedTurn, starts or moves on host, or searches the public web with query. Omit host/projectName for defaults. noProject explicitly omits a project. Use public search terms only, share only on request.',
  'followup + delivery: prepare previews a concrete message with its verified thread without sending. For an explicit send including an initial investigation use send immediately with bodySource text and the message. No second approval needed. Use send with bodySource pending and omit text to send a preview or explicitly retry a retained failure. Never retry on your own. With a selected thread widget omit routing IDs. Keep reference links verbatim in the body. On refusal use cancel.',
  'hold saves locally, confirm_hold confirms an existing local proposal only, queue submits the next message to Codex now without interrupting, steer redirects the active turn, send submits now. For ambiguous queue use choose and ask. Never substitute a new thread. bodySource saved uses the exact saved draft with its attachment, selection uses selected text, text needs text, pending resumes a proposal. Omit IDs for selected targets. Use the verified defaults without asking. Change model, effort, speed or access via look + threadCommand configure with settings when requested.',
  'saved_request + draftCommand edits in place. Append/replace take text, attach uses the selected screenshot, apply completes a pending edit. feature_request + featureMode: save independent drafts, show one canvas-only text (placement below for selected prompt), report last action or retest, search/verify receipts, list, discard, send, send_report or batch. Only submit when expressly requested. Use featureRoute for exact routing, image for capture.',
  'Use edit to change selected objects including original custom cards and arrow labels. Omit text for color-only. batch_edit takes batchEdit (order oldest-first and draftScope board for saved cards). Pin, unpin and resize_pin affect the viewport only. New_page switches once. read_selection uses request-time selection.',
].join(' ');

// Send the model the vocabulary once. Size limits and input validation
// stay in the executable Zod schema even when omitted from the wire.
function toolParameters() {
  const raw = z.toJSONSchema(voiceCanvasSchema, { io: 'input' });
  const omit = new Set([
    '$schema',
    'description',
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'minItems',
    'maxItems',
    'pattern',
    'format',
  ]);
  return JSON.parse(JSON.stringify(raw, (k, v) => (omit.has(k) ? undefined : v)));
}
export const voiceCanvasTool = {
  type: 'function',
  name: VOICE_CANVAS_TOOL,
  strict: false,
  description:
    'Perform one structured room operation. Supply only fields for that action. Use exact IDs from the current context or omit them for selection.',
  parameters: toolParameters(),
} as const;
