import type { TLRecord, TLShape } from '@tldraw/tlschema';
import { makeActivity, makeClaim, type Activity, type RoomOS } from '../../shared/activity';
import { MAX_DEBATE_CLAIMS, debateDeskImportSchema, readDebateDesk } from '../../shared/debate';
import { safeEvidenceUrl } from '../../shared/evidence';
import type { NativeMutation } from '../tldraw-operations';
import { activityEvent, hashId } from './activity-mutations';

type Widget = Extract<TLShape, { type: 'present-widget' }>;
const isWidget = (record: TLRecord): record is Widget =>
  record.typeName === 'shape' && record.type === 'present-widget';

export function findDebate(os: RoomOS) {
  return (
    os.activities.find((a) => a.kind === 'debate' && a.id === os.activeId) ??
    [...os.activities].reverse().find((a) => a.kind === 'debate')
  );
}
export function findActivityStage(records: TLRecord[], activityId: string) {
  return records.find(
    (record): record is Widget =>
      isWidget(record) &&
      record.props.data.capability === 'activity-stage' &&
      record.props.data.activityId === activityId,
  );
}
export function findLegacyDebateDesks(records: TLRecord[]) {
  return records.filter(
    (record): record is Widget =>
      isWidget(record) &&
      record.props.data.capability === 'debate' &&
      record.props.data.generatedAt === undefined,
  );
}

/** The saved copy retains unmapped entries and any scores that already have a value in the activity. */
export function mergeDebateDesks(os: RoomOS, records: TLRecord[], actor: string): NativeMutation {
  const updates: Widget[] = [],
    deletes: string[] = [];
  const stages = new Map<string, Widget>();
  for (const desk of findLegacyDebateDesks(records)) {
    const { data, title, createdBy, createdAt } = desk.props;
    const deskId = desk.id.slice(6);
    const archived = debateDeskImportSchema.safeParse({
      objectId: deskId,
      title,
      state: data.state ?? {},
    });
    if (!archived.success) continue;
    let debate =
      os.activities.find((a) => a.id === data.activityId && a.kind === 'debate') ?? findDebate(os);
    if (!debate) {
      if (os.activities.length >= 4) continue;
      debate = makeActivity(
        'debate',
        createdBy || actor,
        deskId,
        title && title !== 'Debate desk' ? title.slice(0, 180) : undefined,
      );
      debate.createdAt = createdAt;
      debate.ambient = false;
      os.activities.push(debate);
      os.activeId ??= debate.id;
    }
    const imports = (debate.debateDeskImports ??= []);
    const saved = imports.find((item) => item.objectId === deskId);
    if (!saved) {
      if (imports.length >= 24) continue;
      imports.push(archived.data);
      importEntries(debate, archived.data, createdBy || actor);
      activityEvent(debate, actor, 'Merged a saved Debate Desk');
    } else if (JSON.stringify(saved.state) !== JSON.stringify(archived.data.state)) {
      // An older client may still hold edits. Preserve the desk until it can be reviewed.
      continue;
    }

    const primary = stages.get(debate.id) ?? findActivityStage(records, debate.id);
    if (primary) {
      // Preserve any native connections to the old desk as a link to this same activity.
      const anchored = records.some(
        (record) =>
          (record.typeName === 'binding' && (record.fromId === desk.id || record.toId === desk.id)) ||
          (record.typeName === 'shape' && record.parentId === desk.id),
      );
      if (anchored)
        updates.push({
          ...desk,
          props: {
            ...desk.props,
            title: 'Debate link',
            data: { capability: 'activity-link', activityId: debate.id },
          },
        });
      else deletes.push(deskId);
    } else {
      const stage: Widget = {
        ...desk,
        props: {
          ...desk.props,
          title: debate.topic,
          data: { capability: 'activity-stage', activityId: debate.id },
        },
      };
      updates.push(stage);
      stages.set(debate.id, stage);
    }
  }
  return { updates, deletes };
}

function importEntries(
  debate: Activity,
  desk: NonNullable<Activity['debateDeskImports']>[number],
  actor: string,
) {
  const { scores, claims } = readDebateDesk(desk.state);
  scores.forEach((score, index) => {
    // An untouched desk stores zero in both score fields.
    if (score && debate.sides[index].manualScore === undefined) debate.sides[index].manualScore = score;
  });
  for (const saved of claims.slice(0, MAX_DEBATE_CLAIMS - debate.claims.length)) {
    const claim = makeClaim(`desk-${hashId([desk.objectId, saved.id])}`, {
      text: saved.text,
      utteranceId: null,
      speakerId: saved.createdBy ?? actor,
      sideId: debate.sides[saved.side === 'Negative' ? 1 : 0].id,
      origin: 'participant',
    });
    claim.epoch = debate.epoch;
    const sources = [
      ...new Set(saved.sourceURLs?.map(safeEvidenceUrl).filter((url): url is string => !!url)),
    ];
    const quote = saved.quotedEvidence?.trim();
    if (quote && sources.length) {
      claim.manualSources = sources.map((url) => ({
        id: `source-${hashId([claim.id, url])}`,
        url,
        quote,
        actor: saved.createdBy ?? actor,
        at: saved.verifiedAt ?? 0,
        version: claim.version,
      }));
      if (
        saved.status === 'verified' &&
        saved.verifiedBy &&
        saved.verifiedAt !== null &&
        saved.verifiedAt !== undefined
      )
        claim.evidenceVerification = {
          actor: saved.verifiedBy,
          at: saved.verifiedAt,
          version: claim.version,
        };
    }
    if (saved.status === 'disputed') claim.review = 'disputed';
    debate.claims.push(claim);
  }
}
