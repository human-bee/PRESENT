import { boundThreadId } from './thread-target';
import type { CanvasCommand, CanvasSelection, CanvasViewContext } from '../../shared/canvas-commands';
import {
  codexThreadLink,
  exactThreadId,
  featureRequestInputSchema,
  type FeatureRequestInput,
} from '../../shared/feature-request';
import { linearLookupSchema } from '../../shared/codex-linear';
import { appRequestSchema } from '../../shared/codex-apps';
import { CAPABILITIES, type CapabilityKind } from '../../shared/capabilities';
import { STARTER_TOOLS } from '../../shared/starter-tools';
import { voiceCanvasSchema } from '../../shared/voice-canvas';
import { isColorOnlyEdit } from '../../shared/voice-native';
import { capabilityFootprint } from '../widgets/packs';
import { voicePlacement } from './placement';
import { agendaDuration } from '../../shared/timer-agenda';
import { instrumentSize } from '../../shared/room';
import { ACTIVITY_STAGE_SIZE } from '../../shared/activity';

type Position = { x: number; y: number };
type ToolRequest = { name: string; args: Record<string, unknown>; position?: Position };
const starterSizes = {
  poll: instrumentSize('poll') ?? { w: 810, h: 558 },
  teleprompter: { w: 430, h: 420 },
  synth: { w: 360, h: 330 },
};
const objectId = (id: string) => {
  const bare = id.replace(/^shape:/, '');
  if (!bare) throw new Error('Give an exact object ID.');
  return bare;
};

export function voiceFeaturePlan(
  args: unknown,
  utterance: string,
  selection?: CanvasSelection | null,
): FeatureRequestInput {
  const request = featureRequestInputSchema.parse(args);
  if (request.mode === 'report' || request.mode === 'retest' || request.mode === 'list')
    return { mode: request.mode, scope: 'viewport' };
  if (request.mode === 'show')
    return {
      mode: 'show',
      scope: request.scope,
      text: request.text,
      requests: request.requests,
      placement: request.placement,
      // promptAnchor verifies the captured shape by exact ID, including page and visibility.
      target: request.placement === 'below' && selection?.selectedIds.length === 1 ? undefined : request.target,
      useDraft: request.useDraft,
    };
  if (request.mode === 'verify' || request.mode === 'search') {
    const id = request.mode === 'verify' ? boundThreadId(utterance, selection) : undefined;
    return {
      mode: request.mode,
      scope: 'viewport',
      background: true,
      query: id ? codexThreadLink(id) : (request.query ?? request.text?.slice(0, 200)),
      offset: request.offset,
    };
  }
  if (
    request.mode === 'send' ||
    request.mode === 'batch' ||
    request.mode === 'queue' ||
    request.mode === 'send_report'
  ) {
    const link = request.route?.startsWith('codex://') ? exactThreadId(request.route) : undefined;
    const id = boundThreadId(utterance, selection, link);
    if (id && (request.routes || request.route === 'new' || (request.route && !link)))
      throw Error('The proposed route differs from the selected Codex destination. Nothing sent.');
    if (id) request.route = codexThreadLink(id);
    if (request.routes?.some((route) => route.startsWith('codex://') && !utterance.includes(route)))
      throw Error('The batch contains an unverified thread link.');
  }
  return request;
}

export function resolveVoiceCanvas(raw: unknown, view: CanvasViewContext | null): ToolRequest {
  const parsed = voiceCanvasSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error('Invalid canvas ' + (issue.path.join('.') || 'arguments') + '. ' + issue.message);
  }
  const input = parsed.data;
  const { action, target } = input;
  const { placement, text, title } = input;
  const targetId = target ? objectId(target) : undefined;
  const targetShapeId = targetId ? `shape:${targetId}` : undefined;
  const place = (w: number, h: number) => voicePlacement(view, { nearObjectId: target, placement }, { w, h });
  const create = (make: (position: Position) => CanvasCommand, w: number, h: number): ToolRequest => {
    const position = place(w, h);
    if (!view || !position) throw new Error('Open the canvas before placing an object.');
    return { name: 'apply_canvas', args: { pageId: view.pageId, commands: [make(position)] } };
  };
  switch (action) {
    case 'resize_pin': {
      if (!input.scale) throw new Error('Specify how much to resize the pin.');
      if (targetShapeId && input.ids) throw new Error('Choose one pin.');
      const ids = targetShapeId ? [targetShapeId] : input.ids?.map((id) => 'shape:' + objectId(id));
      return { name: 'viewport_pin', args: { command: action, scale: input.scale, ids, targetType: input.targetType } };
    }
    case 'pin':
    case 'unpin': {
      if (targetShapeId && input.ids?.length) throw new Error('Supply one target or a list of IDs.');
      if (action === 'pin' && !input.corner)
        throw new Error('Choose top left, top right, bottom left or bottom right.');
      const ids = targetShapeId ? [targetShapeId] : input.ids?.map((id) => 'shape:' + objectId(id));
      return {
        name: 'viewport_pin',
        args: {
          command: action,
          ...(input.corner && { corner: input.corner }),
          ...(ids && { ids }),
          ...(input.targetType === 'timer' && { targetType: 'timer' }),
        },
      };
    }
    case 'new_page':
      return { name: 'new_page', args: {} };
    case 'read_selection':
      return { name: 'read_selection', args: {} };
    case 'view':
      if (!input.viewCommand) throw new Error('Choose Focus Mode on or off, fit the canvas, or zoom to the selection.');
      return { name: 'set_canvas_view', args: { command: input.viewCommand } };
    case 'look':
      return {
        name: 'read_canvas',
        args: {
          includeImage: input.image ?? false,
          scope: targetShapeId ? 'selection' : (input.scope ?? (view?.selectedIds.length ? 'selection' : 'viewport')),
          ...(targetShapeId ? { targetId: targetShapeId } : {}),
        },
      };
    case 'read_room':
      if (targetId && input.ids?.length) throw new Error('Use a single target or supply object IDs.');
      return {
        name: 'read_room',
        args: { ids: targetId ? [targetId] : (input.ids ?? []).map(objectId), includeData: input.includeData ?? false },
      };
    case 'recall_room':
      return {
        name: 'recall_room',
        args: {
          source: input.source,
          query: input.query,
          id: input.source === 'objects' ? targetId : target,
          offset: input.offset,
          limit: input.limit,
          contentOffset: input.contentOffset,
        },
      };
    case 'select':
      if (!targetShapeId) throw new Error('Use look to find the exact shape ID before selecting.');
      return { name: 'native_controls', args: { command: 'select', ids: [targetShapeId] } };
    case 'task_status':
    case 'add_task':
    case 'decision': {
      if (!view || !text) throw Error('Provide the exact task title or decision.');
      if (action === 'task_status' && !input.taskStatus) throw Error('What status should this task have?');
      return {
        name: 'control_widget',
        args: {
          pageId: view.pageId,
          command: action,
          text,
          id: targetId,
          status: input.taskStatus,
          owner: input.owner,
        },
      };
    }
    case 'flow': {
      if (!input.stages || !view) throw Error('Supply the ordered stages.');
      const w = 170,
        gap = 56;
      const at = place((w + gap) * input.stages.length - gap, 100);
      if (!at) throw Error('Open the canvas first.');
      const commands: CanvasCommand[] = [];
      input.stages.forEach((label, i) => {
        const x = at.x + i * (w + gap),
          y = at.y;
        commands.push({
          type: 'create_geo',
          ref: 'stage' + i,
          x,
          y,
          w,
          h: 100,
          geo: 'rectangle',
          text: label,
          color: input.color ?? 'blue',
          fill: 'semi',
        });
        // Register both endpoints first. A participant can then move a step
        // independently and the connectors stay attached.
        if (i)
          commands.push({
            type: 'create_arrow',
            x: x - gap + 6,
            y: y + 50,
            start: { x: 0, y: 0 },
            end: { x: gap - 12, y: 0 },
            text: '',
            color: 'grey',
            bend: 0,
            startBinding: { toRef: 'stage' + (i - 1), anchor: { x: 1, y: 0.5 } },
            endBinding: { toRef: 'stage' + i, anchor: { x: 0, y: 0.5 } },
          });
      });
      return { name: 'apply_canvas', args: { pageId: view.pageId, commands } };
    }
    case 'note':
    case 'text': {
      if (!text) throw new Error('Read back the words for the label.');
      const width = Math.max(170, Math.min(420, Array.from(text).length * 18));
      const height = Math.ceil((Array.from(text).length * 18) / width) * 42 + 12;
      return create(
        (position) => ({ ...position, type: 'create_text', text, w: width, color: input.color ?? 'black' }),
        width,
        height,
      );
    }
    case 'ink': {
      if (!input.stroke) throw Error('Choose a pen mark.');
      const loop = input.stroke === 'circle';
      const points = loop
        ? Array.from({ length: 41 }, (_, i) => {
            const theta = (i * Math.PI) / 20;
            return { x: 70 + 67 * Math.cos(theta), y: 46 + 41 * Math.sin(theta) + Math.sin(3 * theta) };
          })
        : input.stroke === 'check'
          ? [
              { x: 0, y: 34 },
              { x: 9, y: 43 },
              { x: 24, y: 64 },
              { x: 30, y: 55 },
              { x: 55, y: 26 },
              { x: 81, y: 3 },
            ]
          : [
              { x: 0, y: 4 },
              { x: 21, y: 3 },
              { x: 68, y: 1 },
              { x: 125, y: 4 },
              { x: 145, y: 3 },
            ];
      return create(
        (position) => ({ ...position, type: 'create_draw', points, isClosed: loop, color: input.color ?? 'black' }),
        150,
        96,
      );
    }
    case 'shape':
      return create(
        (position) => ({
          ...position,
          type: 'create_geo',
          w: 78,
          h: 78,
          geo: input.shape ?? 'ellipse',
          text: text ?? '',
          color: input.color ?? 'black',
          fill: 'semi',
        }),
        82,
        82,
      );
    case 'arrow': {
      const direction = input.direction ?? 'right';
      const points = { right: [0, 14, 150, 14], left: [150, 14, 0, 14], up: [14, 150, 14, 0], down: [14, 0, 14, 150] }[
        direction
      ];
      const [ax, ay, bx, by] = points;
      return create(
        (position) => ({
          ...position,
          type: 'create_arrow',
          start: { x: ax, y: ay },
          end: { x: bx, y: by },
          text: text ?? '',
          color: input.color ?? 'black',
          bend: 0,
        }),
        Math.max(ax, bx) + 20,
        Math.max(ay, by) + 20,
      );
    }
    case 'timer': {
      const { seconds, agenda, timerCommand } = input;
      if (timerCommand) {
        if (!view) throw new Error('Open the canvas before controlling a timer.');
        if (seconds !== undefined && !['set', 'extend', 'shorten', 'transfer'].includes(timerCommand)) {
          throw new Error('This command uses the saved duration. Omit seconds.');
        }
        return {
          name: 'control_timer',
          args: {
            pageId: view.pageId,
            id: targetId,
            command: timerCommand,
            ...(title && { title }),
            ...(seconds && { seconds }),
            ...(agenda && { agenda }),
          },
        };
      }
      if (targetId) throw new Error('Choose a timer command to update an existing timer.');
      const duration = seconds ?? (agenda ? agendaDuration(agenda) / 1000 : 0);
      if (!duration) throw new Error('Supply a duration for a new timer, or a command for an existing one.');
      const { w, h } = instrumentSize('timer') ?? { w: 280, h: 230 };
      return {
        name: 'set_timer',
        args: { seconds: duration, title, start: true, ...(agenda && { agenda }) },
        position: place(w, h),
      };
    }
    case 'poll':
    case 'debate': {
      const command = action === 'poll' ? input.pollCommand : input.debateCommand;
      if (!view || !command) throw new Error('Specify the operation for an existing ' + action + '.');
      const common = { pageId: view.pageId, command, ...(targetId && { id: targetId }), ...(text && { text }) };
      if (action === 'poll')
        return {
          name: 'control_poll',
          args: {
            ...common,
            ...(input.options && { options: input.options }),
          },
        };
      const { side, score, claim, crossing, url } = input;
      return {
        name: 'control_debate',
        args: {
          ...common,
          ...(side && { side }),
          ...(score !== undefined && { score }),
          ...(claim && { claim }),
          ...(crossing && { crossing }),
          ...(url && { url }),
        },
      };
    }
    case 'widget': {
      const widget = input.widget;
      if (!widget) throw new Error('Choose a built-in instrument or discover a connected app.');
      if ((widget === 'poll' && input.pollCommand) || (widget === 'debate' && input.debateCommand)) {
        return resolveVoiceCanvas({ ...input, action: widget }, view);
      }
      if (STARTER_TOOLS.some((starter) => starter === widget)) {
        const { w, h } = starterSizes[widget as keyof typeof starterSizes];
        return {
          name: 'add_starter',
          args: {
            starter: widget,
            title,
            ...(widget === 'poll' && {
              ...(text && { question: text }),
              ...(input.options && { options: input.options }),
            }),
          },
          position: place(w, h),
        };
      }
      const capability = CAPABILITIES.find((item) => item.kind === widget)?.kind as CapabilityKind;
      const { w, h } = capability === 'debate' ? ACTIVITY_STAGE_SIZE : capabilityFootprint(capability);
      return {
        name: 'add_capability',
        args: { capability, title, ...(text ? { content: text } : {}) },
        position: place(w, h),
      };
    }
    case 'batch_edit':
      if (!input.batchEdit) throw new Error('Specify the changes to make to the selected objects.');
      return { name: 'edit_canvas_selection', args: input.batchEdit };
    case 'undo_edit':
      return { name: 'undo_assistant_edit', args: {} };
    case 'edit': {
      const selected =
        view?.selectedIds.length === 1 ? view.shapes.find((shape) => shape.id === view.selectedIds[0]) : undefined;
      const existing = targetShapeId ? view?.shapes.find((shape) => shape.id === targetShapeId) : selected;
      const { objectPlacement, alignment, scale, color, labelColor, targetType } = input;
      if (
        title &&
        existing?.type === 'present-widget' &&
        !existing.timer &&
        !objectPlacement &&
        !alignment &&
        scale === undefined &&
        !color &&
        !labelColor &&
        !text
      ) {
        return { name: 'patch_object', args: { id: objectId(existing.id), title } };
      }
      if (isColorOnlyEdit(input)) {
        return {
          name: 'edit_native_object',
          args: { target: target ?? selected?.id, ...(targetType && { targetType }), color },
        };
      }
      return {
        name: 'edit_native_object',
        args: { target, targetType, objectPlacement, ...(alignment && { alignment }), scale, color, labelColor, text },
      };
    }
    case 'annotate':
      if (!input.callouts) throw new Error('Describe the canvas annotations to draw.');
      return { name: 'annotate_canvas', args: { callouts: input.callouts } };
    case 'remove':
      if (!targetId) throw new Error('Give the exact ID of the object to remove.');
      return { name: 'remove_object', args: { id: targetId } };
    case 'generate_image': {
      if (!text) throw new Error('Describe the image to generate.');
      if (!input.referenceIds) throw new Error('Give referenceIds explicitly. Use an empty list for a new image.');
      if (!view) throw new Error('Open the canvas before generating an image.');
      const referenceIds = input.referenceIds.map(objectId);
      if (new Set(referenceIds).size !== referenceIds.length) throw new Error('Choose each image reference only once.');
      return { name: 'generate_image', args: { prompt: text, referenceIds }, position: place(512, 512) };
    }
    case 'apps':
      return { name: 'discover_apps', args: { profile: input.profile } };
    case 'add_app':
      if (!input.profile || !input.tool) throw new Error('Discover the exact connected profile and app tool first.');
      return {
        name: 'link_app',
        args: { serverProfile: input.profile, toolName: input.tool, toolInput: input.input ?? {} },
        position: place(520, 440),
      };
    case 'applet':
      if (!text) throw new Error('Describe what the interactive applet should do.');
      return {
        name: 'create_widget',
        args: { prompt: text, selection: targetId ? [targetId] : [] },
        position: place(560, 590),
      };
    case 'instrument':
      if (!input.instrument) throw Error('Choose a Classic tool.');
      return { name: 'open_instrument', args: { instrument: input.instrument } };
    case 'linear_lookup':
      if (!text) throw new Error('Give a Linear issue ID or a short search.');
      return { name: 'lookup_linear', args: linearLookupSchema.parse({ query: text }) };
    case 'codex_app':
      return { name: 'run_codex_app', args: appRequestSchema.parse({ app: input.app, prompt: text }) };
    case 'workspace':
    case 'saved_request':
    case 'followup':
      throw Error('This operation requires the private room tools.');
    case 'feature_request': {
      const mode = input.featureMode ?? 'save';
      if (!text && !input.requests?.length && (mode === 'save' || (mode === 'show' && !input.useDraft))) {
        throw new Error('Describe the PRESENT feature or upgrade to request.');
      }
      return {
        name: 'file_feature_request',
        args: featureRequestInputSchema.parse({
          mode,
          text,
          requests: input.requests,
          image: input.image,
          callouts: input.callouts,
          ...(input.useDraft && { useDraft: true }),
          ...(input.placement === 'below' && { placement: 'below' }),
          ...(title && { title }),
          ...(input.query !== undefined && { query: input.query }),
          ...(input.offset !== undefined && { offset: input.offset }),
          ...(input.featureRoute && { route: input.featureRoute }),
          ...(input.featureRoutes && { routes: input.featureRoutes }),
          scope: input.scope ?? (target ? 'selection' : 'viewport'),
          target,
        }),
      };
    }
    case 'compose':
      if (!text) throw new Error('Describe the native scene to compose.');
      return { name: 'ask_canvas', args: { prompt: text }, position: place(420, 340) };
  }
}
