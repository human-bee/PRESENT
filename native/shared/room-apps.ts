import { z } from 'zod';

export const ROOM_APPS = 'present-room';
export const checkIn = z.object({
  name: z.string().trim().min(1).max(80),
  yesterday: z.string().trim().max(300),
  next: z.string().trim().max(300),
  blocked: z.string().trim().max(300),
}).strict();

export const linearBoard = z.object({
  account: z.string().min(1).max(160),
  items: z.array(z.object({
    id: z.string().max(100), title: z.string().max(300),
    status: z.string().max(100).optional(),
    url: z.string().max(1000).regex(/^https:\/\/linear\.app\//).optional(),
  }).strict()).max(8),
}).strict();

const query = z.object({ query: z.string().trim().min(1).max(600) }).strict();
const starter = z.object({ query: z.string().max(600).optional() }).strict();
export const forecastRequest = z.object({
  location: z.string().trim().min(2).max(120),
  days: z.number().int().min(1).max(14),
  unit: z.enum(['celsius', 'fahrenheit']),
}).strict();
export const forecast = forecastRequest.extend({
  place: z.string().max(300), at: z.number(),
  periods: z.array(z.object({
    day: z.string().max(12), lo: z.number(), hi: z.number(), sky: z.string().max(32),
    chance: z.number().nullable(), wind: z.number().nullable(), direction: z.string().max(4),
  })).max(14),
});
export const links = z.array(z.object({
  title: z.string().max(200), url: z.string().max(1500).refine(value => {
    try { const u = new URL(value); return ['https:', 'http:'].includes(u.protocol) && !u.username && !u.password; }
    catch { return false; }
  }),
})).max(6);
export const findings = query.extend({ answer: z.string().max(3600), sources: links, at: z.number() });
const researchState = z.object({ latest: findings.optional(), bookmarks: links.optional() }).strict();

export const roomApps = {
  standup: {
    title: 'Standup check-in', input: z.object({}).strict(),
    state: z.record(z.string().regex(/^person-.{1,100}$/), checkIn),
  },
  linear_board: { title: 'Linear issues', input: linearBoard, state: z.never() },
  weather: { title: 'Weather forecast', input: starter, state: z.object({ latest: forecast }).strict() },
  research: { title: 'Research panel', input: starter, state: researchState },
  video_search: { title: 'YouTube search', input: starter, state: z.object({ latest: findings }).strict() },
} as const;
export type RoomAppName = keyof typeof roomApps;
export function isRoomApp(name: string): name is RoomAppName {
  return Object.hasOwn(roomApps, name);
}

/** Only the app that owns an action can call it. The host supplies the actor. */
export const roomActions = {
  submit_check_in: {
    app: 'standup', title: 'Share my check-in', input: checkIn,
    patch: (actor: string, result: unknown) => ({ [`person-${actor}`]: checkIn.parse(result) }),
  },
  get_forecast: {
    app: 'weather', title: 'Get forecast', input: forecastRequest,
    patch: (_actor: string, result: unknown) => ({ latest: forecast.parse(result) }),
  },
  search_sources: {
    app: 'research', title: 'Look up sources', input: query,
    patch: (_actor: string, result: unknown) => ({ latest: findings.parse(result) }),
  },
  bookmark_sources: {
    app: 'research', title: 'Save sources', input: z.object({ bookmarks: links }).strict(),
    patch: (_actor: string, result: unknown) => researchState.pick({ bookmarks: true }).parse(result),
  },
  search_videos: {
    app: 'video_search', title: 'Find YouTube videos', input: query,
    patch: (_actor: string, result: unknown) => ({ latest: findings.parse(result) }),
  },
  embed_video: {
    app: 'video_search', title: 'Embed video', input: z.object({ url: z.string().max(2048) }).strict(),
    patch: () => null,
  },
  review_linear: {
    app: 'linear_board', title: 'Review in PRESENT',
    input: z.object({ action: z.enum(['lookup', 'create', 'update', 'move']), issue: z.string().max(100).optional(), text: z.string().max(500).optional() }).strict(),
    patch: () => null,
  },
  add_research: {
    app: 'research', title: 'Add as a room source', input: z.object({}).strict(),
    patch: () => null,
  },
} as const satisfies Record<string, {
  app: RoomAppName; title: string; input: z.ZodObject;
  patch: (actor: string, result: unknown) => Record<string, unknown> | null;
}>;

export function roomAction(app: string, tool: string) {
  if (!Object.hasOwn(roomActions, tool)) return;
  const action = roomActions[tool as keyof typeof roomActions];
  return action.app === app ? action : undefined;
}
