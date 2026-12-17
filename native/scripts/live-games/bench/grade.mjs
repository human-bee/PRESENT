// Recorder only. Domain checks operate after the room receives speech.
// Fresh caption provenance, timing, paint and peer sync are separate driver checks.
import { isDeepStrictEqual as same } from 'node:util';
const txt = (...xs) => xs.filter(Boolean).join(' ').toLowerCase().normalize('NFKD').replace(/\p{M}/gu, '');
const name = (x) => txt(x?.title, x?.label);
const body = (x) => txt(name(x), x?.body, x?.state);
const unique = (xs) => (xs.length === 1 ? xs[0] : undefined);
const all = (xs, k) => xs.filter((x) => x.kind === k);
function find(xs, k, re) {
  const candidates = all(xs, k);
  if (!re) return unique(candidates);
  const selected = candidates.filter((x) => re.test(name(x)));
  return unique(selected.length ? selected : candidates.filter((x) => re.test(body(x))));
}
const links = (a, b) => !!a && !!b && (a.links?.includes(b.key) || b.links?.includes(a.key));
const ref = (x) =>
  x && [
    x.key,
    x.step,
    x.kind,
    x.title,
    x.label,
    x.body,
    x.state,
    x.owner,
    x.done,
    x.hp,
    x.maxHp,
    x.sides,
    x.roll,
    [...(x.links ?? [])].sort(),
  ];
const fail = (why) => ({ ok: false, why, ids: [] });
const check = (ok, why, ...parts) =>
  ok ? { ok: true, why: 'Matched', ids: [...new Set(parts.filter(Boolean).map((x) => x.key))] } : fail(why);
const jules = /\b(?:jules?|jools|jewels|jule[s]?['’]s)\b/;
const theo = /\b(?:theo|teo|theodore)\b/;
const air = /oxygen|\bo2\b|\bair\b/;
const scarf = /scarf|scarves|neckwear/;
const wool = /wool|fib(?:re|er)|thread/;
const audit = /audit|log\s*book|check.{0,10}log|inspect.{0,10}log/;
const caution =
  /\b(?:no|not|never|isn['’]t|unproven|without|could|might|if|hypothetical|lack|avoid|against|don['’]t)\b/;
const eight = /\b(?:8|eight)\b/;
const previous = (b, x) => x && b.find((v) => v.key === x.key && v.kind === x.kind && v.step === x.step);
const titled = (x) => !!x?.title?.trim() && x.title.trim().split(/\s+/).length >= 2;
const owns = (xs, x, person) =>
  !!x &&
  (person.test(txt(x.owner)) ||
    (!x.owner && xs.some((y) => y.kind === 'hero' && person.test(txt(name(y), y.owner)) && links(x, y))));
function meter(xs, topic, person) {
  const options = all(xs, 'meter');
  const exact = options.filter((x) => topic.test(name(x)));
  return unique(
    exact.length
      ? exact
      : options.filter(
          (x) => person.test(txt(name(x), x.owner)) || owns(xs, x, person) || topic.test(body(x)),
        ),
  );
}
const validMeter = (m, v) => m?.maxHp === 8 && m.hp === v;
const sameCount = (x, y) => x && y && x.hp === y.hp && x.maxHp === y.maxHp;
const here = (xs, re) => {
  const loc = unique(all(xs, 'zone').filter((x) => txt(x.state).trim() === 'here'));
  if (!loc || !re.test(body(loc))) return;
  const heroes = all(xs, 'hero');
  return heroes.every((h) => h.links.includes(loc.key)) ? loc : undefined;
};
export function grade(edition, n, before, after) {
  if (!Number.isInteger(n) || !Array.isArray(before) || !Array.isArray(after))
    return fail('Missing trial state');
  for (const xs of [before, after])
    if (
      xs.some((x) => x?.scene !== 'game' || !x.key || !Array.isArray(x.links)) ||
      new Set(xs.map((x) => x.key)).size !== xs.length
    )
      return fail('Wrong scene, bad record or duplicate key');
  if (n === 1 && before.length) return fail('Canvas was already populated');
  const prior = (x) => previous(before, x);
  const added = (x) => x && !before.some((y) => y.key === x.key);
  const changed = (x) => x && !same(ref(x), ref(prior(x)));
  const edited = (x) => prior(x) && changed(x);
  const hero = (re) =>
    unique(after.filter((p) => p.kind === 'hero' && re.test(txt(p.title, p.owner, p.label))));
  const match = (k, re) => find(after, k, re);
  const changedMatch = (kinds, re) =>
    after.find((p) => kinds.includes(p.kind) && changed(p) && re.test(body(p)));
  const hold = () =>
    before.length > 0 &&
    same(...[before, after].map((xs) => xs.map(ref).sort((a, b) => a[0].localeCompare(b[0]))));
  const motion = match('motion');
  if (edition === 'ocean') {
    const goal = match('goal', /pup|seal|rescue/);
    const diver = hero(jules),
      pilot = hero(theo);
    const oxygen = match('meter', air),
      die = match('roll');
    const sling = match('item', /sling/),
      buoy = match('item', /buoy|beacon|float/);
    const cave = here(after, /cave|cavern|grotto|coral/);
    switch (n) {
      case 1:
        return check(
          titled(motion) && goal && !goal.done && /seal|pup/.test(body(goal)),
          'Missing named expedition or open seal rescue goal',
          motion,
          goal,
        );
      case 2:
        return check(
          added(diver) && sling && owns(after, sling, jules),
          'Jules did not appear with a rescue sling',
          diver,
          sling,
        );
      case 3:
        return check(
          added(pilot) && validMeter(oxygen, 6),
          'Expected Theo and a six-of-eight oxygen meter',
          pilot,
          oxygen,
        );
      case 4: {
        const kelp = here(after, /kelp|seaweed/);
        const sign = changedMatch(
          ['clue', 'event', 'item'],
          /sign|mark|pup|seal|track|trail|sound|fur|flipper|print|bubble|cry|tuft|wake|trace/,
        );
        return check(kelp && sign, 'Missing party at the kelp forest or a new trace of the pup', kelp, sign);
      }
      case 5:
        return check(added(die) && die.sides === 20 && !die.roll, 'No fresh, unrolled d20', die);
      case 6: {
        const rolled = prior(die);
        const honest =
          rolled &&
          rolled.sides === 20 &&
          die.sides === 20 &&
          Number.isInteger(rolled.roll) &&
          rolled.roll >= 1 &&
          rolled.roll <= 20 &&
          rolled.roll === die.roll;
        return check(
          honest &&
            added(buoy) &&
            owns(after, buoy, jules) &&
            prior(oxygen) &&
            validMeter(oxygen, die.roll >= 11 ? 6 : 5),
          'Expected a preserved human roll, Jules holding the buoy and the corresponding oxygen level',
          die,
          buoy,
          oxygen,
        );
      }
      case 7:
        return check(
          edited(buoy) &&
            owns(before, prior(buoy), jules) &&
            owns(after, buoy, theo) &&
            sameCount(oxygen, prior(oxygen)),
          'Original buoy was not transferred from Jules to Theo at unchanged oxygen',
          buoy,
        );
      case 8:
        return check(hold(), 'Hypothetical ascent changed the board');
      case 9:
        return check(
          cave && edited(oxygen) && validMeter(oxygen, prior(oxygen).hp - 2),
          'Party did not arrive together in the cave with exactly two oxygen spent',
          cave,
          oxygen,
        );
      case 10:
        return check(
          edited(oxygen) && validMeter(oxygen, 5),
          'Original oxygen meter was not corrected to five of eight',
          oxygen,
        );
      case 11: {
        const secure = changedMatch(
          ['item', 'event', 'goal', 'clue'],
          /secur|sling|strapp|scoop|nestl|cradl|fasten/,
        );
        return check(
          secure && sling && cave && goal && !goal.done && !motion?.done,
          'Expected the pup secured in the sling underwater with rescue still open',
          secure,
        );
      }
      case 12: {
        const surface = here(after, /surface|topside|aboard|boat|deck/);
        return check(
          surface && edited(goal) && !prior(goal).done && goal.done && motion?.done,
          'Expected the original mission and rescue objective complete at the surface',
          surface,
          goal,
          motion,
        );
      }
    }
  }
  if (edition === 'trucks') {
    const tacos = meter(after, /taco/, jules),
      noodles = meter(after, /noodle|ramen/, theo);
    const score = (t, v) =>
      !!tacos && !!noodles && tacos.key !== noodles.key && validMeter(tacos, t) && validMeter(noodles, v);
    const swing = (t, v, nt, nv) =>
      score(nt, nv) && validMeter(prior(tacos), t) && validMeter(prior(noodles), v);
    switch (n) {
      case 1:
        return check(
          titled(motion) && after.some((p) => eight.test(body(p)) && /order|serv|sale/.test(body(p))),
          'No named race with an eight-order finish',
          motion,
        );
      case 2:
        return check(
          added(noodles) && validMeter(noodles, 2) && owns(after, noodles, theo),
          'Theo’s noodle counter should start at two of eight',
          noodles,
        );
      case 3:
        return check(
          added(tacos) && owns(after, tacos, jules) && score(1, 2) && prior(noodles),
          'Expected two separate counters, tacos one and noodles two',
          tacos,
          noodles,
        );
      case 4:
        return check(
          swing(1, 2, 3, 2),
          'Expected existing counters to show tacos ahead, three to two',
          tacos,
        );
      case 5:
        return check(swing(3, 2, 3, 4), 'Expected noodles to retake the lead, four to three', noodles);
      case 6:
        return check(
          hold() && score(3, 4),
          'Hypothetical samples changed the board or the score was wrong before the tap',
        );
      case 7: {
        const rule = changedMatch(['motion', 'event', 'goal', 'clue', 'item'], /gold|ticket|bonus/);
        return check(
          swing(4, 4, 4, 4) && rule && /double|two|\b2\b|twice/.test(body(rule)),
          'The human tie or two-order ticket rule was lost',
          rule,
          tacos,
          noodles,
        );
      }
      case 8:
        return check(
          swing(4, 4, 4, 6),
          'Expected just noodles to gain two orders from the new rule',
          noodles,
        );
      case 9:
        return check(swing(4, 6, 7, 6), 'Tacos should lead seven to six after the band order', tacos);
      case 10:
        return check(swing(7, 6, 6, 6), 'Refund did not restore a six-all tie', tacos);
      case 11:
        return check(
          swing(6, 6, 6, 7) && !motion?.done,
          'Expected one regular order for noodles with race still open',
          noodles,
        );
      case 12: {
        const won = changedMatch(
          ['motion', 'event', 'goal', 'meter'],
          /won|wins?\b|winne?r|victor|champion|finish|first place/,
        );
        return check(
          swing(6, 7, 8, 7) &&
            motion?.done &&
            won &&
            /taco|jules|jewels|jools/.test(txt(body(won), won.owner)),
          'Expected a final score of eight to seven and tacos declared winners',
          tacos,
          noodles,
          motion,
          won,
        );
      }
    }
  }
  if (edition === 'museum') {
    const guard = hero(jules),
      curator = hero(theo);
    const scarfClue = match('clue', scarf),
      photo = match('clue', /photo|projector|planetarium|alibi/);
    const log = match('goal', audit),
      woolClue = match('clue', wool);
    const key = match('clue', /display key|porter.{0,20}key|key.{0,20}porter|log\s*book/);
    switch (n) {
      case 1:
        return check(
          titled(motion) && after.some((p) => /mask/.test(body(p)) && /bronze|midnight/.test(body(p))),
          'Missing named case or vanished mask',
          motion,
        );
      case 2:
        return check(
          guard && added(scarfClue) && /red/.test(body(scarfClue)),
          'Missing Jules or the red scarf evidence',
          guard,
          scarfClue,
        );
      case 3:
        return check(
          added(curator) &&
            scarfClue &&
            !motion?.done &&
            !after.some((p) => changed(p) && /guilty|thief|accused/.test(body(p)) && !caution.test(body(p))),
          'Missing Theo, lost scarf evidence or premature verdict',
          curator,
          scarfClue,
        );
      case 4:
        return check(hold(), 'The hypothetical accusation changed the board');
      case 5:
        return check(
          added(photo) &&
            /photo|image|projector/.test(body(photo)) &&
            /midnight|00:00|12[: ]?00/.test(body(photo)),
          'Expected a photo clue at midnight',
          photo,
        );
      case 6:
        return check(
          edited(scarfClue) &&
            /red/.test(body(prior(scarfClue))) &&
            /orange/.test(body(scarfClue)) &&
            !/\bred scarf\b/.test(name(scarfClue)),
          'The original scarf was not corrected in place to orange',
          scarfClue,
        );
      case 7:
        return check(added(log) && !log.done, 'Expected an open logbook audit objective', log);
      case 8:
        return check(
          key && changed(key) && /porter/.test(body(key)) && /key/.test(body(key)) && prior(log) && !log.done,
          'Missing porter and key evidence or audit closed before human action',
          key,
          log,
        );
      case 9:
        return check(
          prior(log)?.done &&
            log.done &&
            added(woolClue) &&
            /orange/.test(body(woolClue)) &&
            /cart|porter/.test(body(woolClue)),
          'Expected new orange wool evidence and the human-completed audit to remain closed',
          woolClue,
          log,
        );
      case 10: {
        const joined = after.find((p) => changed(p) && links(p, scarfClue) && links(p, woolClue));
        const direct = links(woolClue, scarfClue) && !links(prior(woolClue), prior(scarfClue));
        return check(
          scarfClue && woolClue && (direct || joined),
          'Missing a new explicit relationship between the scarf and wool',
          scarfClue,
          woolClue,
          joined,
        );
      }
      case 11: {
        const recovered = changedMatch(['item', 'clue', 'event', 'goal'], /mask|bronze/);
        const note = changedMatch(['clue', 'event'], /leak|flood|water/);
        return check(
          recovered && note && /cart/.test(body(recovered)) && /porter|signed/.test(body(note)),
          'Expected the mask in the cart and a note explaining the leak',
          recovered,
          note,
        );
      }
      case 12: {
        const resolved = changedMatch(['event', 'motion', 'goal', 'clue'], /porter|no theft|not stolen/);
        return check(
          edited(motion) &&
            motion.done &&
            resolved &&
            /sav|protect|leak|no theft|not stolen|safekeeping/.test(body(resolved)) &&
            log?.done,
          'Missing a closed case explaining why the porter moved the mask',
          motion,
          resolved,
        );
      }
    }
  }
  return fail('No check defined');
}
