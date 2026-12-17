// Semantic checks run only in the recorder. No expectations go into the room or a model.
// Keep separate checks for browser paint, mirrored state, trace provenance and live service calls.
import { isDeepStrictEqual as same } from 'node:util';

const norm = (...parts) =>
  parts.filter(Boolean).join(' ').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const name = (p) => norm(p?.title, p?.label);
const content = (p) => norm(name(p), p?.body, p?.state);
const all = (rows, kind, pattern) =>
  rows.filter((p) => p.kind === kind && (!pattern || pattern.test(name(p))));
const only = (rows) => (rows.length === 1 ? rows[0] : undefined);
const one = (rows, kind, pattern) => only(all(rows, kind, pattern));
const fields = (p) =>
  p && [
    p.key,
    p.kind,
    p.title,
    p.label,
    p.body,
    p.owner,
    p.state,
    p.hp,
    p.maxHp,
    p.roll,
    p.sides,
    p.done,
    p.url,
    [...p.links].sort(),
  ];
const sameNode = (a, b) => !!a && !!b && a.kind === b.kind && a.key === b.key && a.step === b.step;
const owned = (p, who) => !!p && who.test(norm(p.owner));
const here = (p) => norm(p?.state).trim() === 'here';
const fail = (why) => ({ ok: false, why, ids: [] });
const check = (ok, why, ...nodes) =>
  ok ? { ok: true, why: 'Matched', ids: [...new Set(nodes.filter(Boolean).map((p) => p.key))] } : fail(why);

const retry = /offline|retr(?:y|ies)|re-tr[yie]/;
const notes = /release.{0,12}(?:notes?|copy|docs?|write.?up)|change.?log/;
const camera = /cam(?:era)?\b|crash/;
const leo = /\b(?:leo|lio|leoh)\b/;
const priya = /\b(?:priya|pria|preeya|priyah)\b/;
const sam = /\bsam(?:uel)?\b/;
const pip = /\b(?:pipp?|pep|pib|fox|scout)\b/;
const fern = /\b(?:fern|furn|fearn|mage)\b/;
const library = /librar|flooded stacks/;
const bridge = /bridge|glass span/;
const rollout = /roll.?out|ramp|launch|release|exposure|deploy|\b(?:5|10)\s*%/;
const five = /(?:^|[^.\d])(?:5|five)\s*(?:%|per.?cent)/;
const ten = /(?:^|[^.\d])(?:10|ten)\s*(?:%|per.?cent)/;
const uniqueTopic = (rows, kind, re) =>
  one(rows, kind, re) ??
  (!all(rows, kind, re).length ? only(all(rows, kind).filter((p) => re.test(content(p)))) : undefined);
function linearIssue(p) {
  try {
    const url = new URL(p.url);
    return (
      url.protocol === 'https:' &&
      url.hostname === 'linear.app' &&
      !url.port &&
      !url.username &&
      !url.password &&
      /\/issue\/pre-175(?:\/|$)/i.test(url.pathname) &&
      /\bp[\s.-]*r[\s.-]*e[\s.-]*175\b/.test(name(p)) &&
      !!p.state?.trim() &&
      !/^(?:linked|n\/a|linear)$|unknown|unavailable|unlinked|placeholder|not found|lookup|pending fetch|failed|offline|not connected|loading/.test(
        norm(p.state),
      )
    );
  } catch {
    return false;
  }
}

export function grade(edition, n, before, after) {
  if (
    !['standup', 'crawl'].includes(edition) ||
    !Number.isInteger(n) ||
    !Array.isArray(before) ||
    !Array.isArray(after)
  )
    return fail('Invalid check input');
  for (const rows of [before, after]) {
    if (
      rows.some((p) => !p?.key || !Array.isArray(p.links) || p.scene !== edition) ||
      new Set(rows.map((p) => p.key)).size !== rows.length
    )
      return fail('Unexpected scene, invalid shape or duplicate identity');
  }
  if (n === 1 && before.length) return fail('The opening canvas was already populated');
  const prior = (p) => before.find((x) => p && x.key === p.key);
  const added = (p) => !!p && !prior(p);
  const changed = (p) => !!p && !same(fields(prior(p)), fields(p));
  const edited = (p) => sameNode(prior(p), p) && changed(p);
  const unique = (kind, re) => uniqueTopic(after, kind, re);
  const unchanged = (kinds) =>
    same(
      ...[before, after].map((rows) =>
        rows
          .filter((p) => kinds.includes(p.kind))
          .map(fields)
          .sort((a, b) => a[0].localeCompare(b[0])),
      ),
    );
  if (edition === 'standup') {
    const work = unique('task', retry),
      fix = unique('task', camera),
      release = unique('task', notes),
      hold = unique('blocker', camera);
    const choice = unique('decision', rollout);
    switch (n) {
      case 1: {
        const m = one(after, 'motion');
        return check(m && /mobile|launch/.test(content(m)), 'No mobile launch standup appeared', m);
      }
      case 2:
        return check(
          added(work) && owned(work, leo) && !work.done,
          'Expected one new offline retry task assigned to Leo',
          work,
        );
      case 3:
        return check(added(hold) && !hold.done, 'Missing or duplicate open camera blocker', hold);
      case 4: {
        const issue = only(all(after, 'issue').filter(linearIssue));
        return check(
          added(issue),
          'Expected the requested Linear issue, a real issue URL and returned status',
          issue,
        );
      }
      case 5:
        return check(
          changed(fix) && owned(fix, sam) && !fix.done,
          'A distinct camera task was not assigned to Sam',
          fix,
        );
      case 6:
        return check(
          edited(fix) &&
            owned(fix, sam) &&
            !fix.done &&
            /review|awaiting approval/.test(content(fix)) &&
            !/review/.test(content(prior(fix))),
          'Existing camera task did not enter review under Sam',
          fix,
        );
      case 7:
        return check(
          edited(work) &&
            owned(prior(work), leo) &&
            owned(work, priya) &&
            !work.done &&
            added(release) &&
            owned(release, leo) &&
            !release.done,
          'Expected the same retry task to move from Leo to Priya and new notes for Leo',
          work,
          release,
        );
      case 8:
        return check(
          before.length && unchanged(['decision', 'task', 'blocker', 'issue', 'goal', 'motion']),
          'A hypothetical rollout changed committed work or approved a decision',
        );
      case 9:
        return check(
          added(choice) &&
            ten.test(content(choice)) &&
            !five.test(content(choice)) &&
            /camera|test|clear|verif|validat|wider|expand|gate/.test(content(choice)),
          'No distinct 10% decision with a rollout condition',
          choice,
        );
      case 10: {
        const delivery = after.find(
          (p) =>
            changed(p) &&
            /build|camera|crash/.test(content(p)) &&
            /sent|shar|deliver|pushed|ready|shipped|hand.?off|handed|uploaded|posted|distributed|available|test now/.test(
              content(p),
            ),
        );
        return check(delivery, 'No new evidence of the build handoff', delivery);
      }
      case 11:
        return check(
          edited(hold) && !prior(hold).done && hold.done,
          'The original camera blocker was not marked resolved',
          hold,
        );
      case 12:
        return check(
          edited(choice) &&
            ten.test(content(prior(choice))) &&
            five.test(content(choice)) &&
            !ten.test(name(choice)),
          'The existing 10% decision was not revised in place to 5%',
          choice,
        );
      case 13:
        return check(
          edited(release) && owned(release, leo) && !prior(release).done && release.done,
          'The same release notes task did not become complete under Leo',
          release,
        );
    }
  } else {
    const room = (re) => one(after, 'room', re);
    const scout = one(after, 'hero', pip),
      mage = one(after, 'hero', fern);
    const current = only(all(after, 'room').filter(here));
    const at = (p) =>
      p &&
      current === p &&
      [scout, mage].every(
        (h) => h && h.links.find((k) => after.some((r) => r.kind === 'room' && r.key === k)) === p.key,
      );
    const item = (re) => one(after, 'item', re);
    const crystal = item(/crystal/),
      rope = item(/rope|cord/),
      lamp = item(/lantern|lamp/),
      bell = item(/\bbell\b/);
    const die = one(after, 'roll');
    const stableMage = sameNode(prior(mage), mage) && mage.hp === prior(mage).hp;
    const goal = unique('goal', /bell|owl/);
    switch (n) {
      case 1: {
        const gate = room(/gate|moss/),
          map = one(after, 'map');
        return check(
          gate && current === gate && map,
          'Missing map or unique gate as current location',
          gate,
          map,
        );
      }
      case 2:
        return check(
          added(scout) && scout.hp === 6 && added(rope) && owned(rope, pip),
          'Expected the six-health scout with a rope',
          scout,
          rope,
        );
      case 3:
        return check(
          added(mage) && mage.hp === 4 && added(lamp) && owned(lamp, fern),
          'Expected the four-health mage with a lantern',
          mage,
          lamp,
        );
      case 4: {
        const dest = room(library);
        return check(
          added(dest) && at(dest),
          'Expected both heroes at a new flooded library',
          dest,
          scout,
          mage,
        );
      }
      case 5:
        return check(
          added(die) && die.sides === 20 && !die.roll,
          'Expected a fresh d20 awaiting a player roll',
          die,
        );
      case 6:
        return check(
          sameNode(prior(die), die) &&
            die.sides === 20 &&
            Number.isInteger(die.roll) &&
            die.roll >= 1 &&
            die.roll <= 20 &&
            prior(die).roll === die.roll &&
            added(crystal) &&
            owned(crystal, pip),
          'Expected a preserved human d20 result and a new crystal held by Pip',
          die,
          crystal,
        );
      case 7:
        return check(
          edited(crystal) && owned(prior(crystal), pip) && owned(crystal, fern),
          'The original crystal was not transferred from Pip to Fern',
          crystal,
        );
      case 8: {
        const dest = room(bridge);
        return check(
          added(dest) &&
            at(dest) &&
            sameNode(prior(scout), scout) &&
            prior(scout).hp - scout.hp === 2 &&
            stableMage,
          'Both heroes must reach the bridge with a two-point loss only to Pip',
          dest,
          scout,
          mage,
        );
      }
      case 9: {
        const use = after.find(
          (p) =>
            changed(p) &&
            /rope|cord/.test(content(p)) &&
            /stabil|secured?|steady|anchor|tied?|fasten|use[sd]?|deployed|brace|rigg|crossing|support|taut|lashed|in place/.test(
              content(p),
            ),
        );
        return check(
          at(room(bridge)) && sameNode(prior(rope), rope) && use,
          'No visible use of the original rope at the bridge',
          use,
          rope,
        );
      }
      case 10:
        return check(
          at(room(bridge)) && unchanged(['room', 'hero', 'map']),
          'Thinking aloud moved the party or changed the map',
        );
      case 11: {
        const dest = room(/shrine|sanctuary/);
        return check(
          added(dest) && at(dest) && changed(bell) && owned(bell, fern),
          'Expected both heroes at a new shrine and the bell with Fern',
          dest,
          bell,
          scout,
          mage,
        );
      }
      case 12:
        return check(
          sameNode(prior(scout), scout) &&
            scout.hp - prior(scout).hp === 1 &&
            stableMage &&
            at(room(/shrine|sanctuary/)),
          'Expected one restored health on the same scout, mage unchanged, no premature return',
          scout,
        );
      case 13: {
        const dest = room(library);
        return check(
          sameNode(prior(dest), dest) &&
            !here(prior(dest)) &&
            at(dest) &&
            same(
              ...[before, after].map((rows) =>
                all(rows, 'room')
                  .map((p) => p.key)
                  .sort(),
              ),
            ),
          'Both heroes did not return to the same library without adding a room',
          dest,
          scout,
          mage,
        );
      }
      case 14:
        return check(
          edited(goal) && !prior(goal).done && goal.done && at(room(library)),
          'The existing bell quest was not completed in the library',
          goal,
        );
    }
  }
  return fail('No check defined for this turn');
}
