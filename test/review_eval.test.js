'use strict';
require('./helpers/tmp-cleanup');
// Review findings for scripts/eval-compile.js score(): each test shows a check that does not measure
// what it claims (false pass or false fail).
const test = require('node:test');
const assert = require('node:assert');
const { score, fixtures } = require('../scripts/eval-compile');

const fx = (name) => fixtures.find((x) => x.name === name);

test('review: mustContain short facts are not satisfied by unrelated words or meeting timestamps', () => {
  const f = fx('long-ramble-meeting-en');
  // A compile that LOST Ben and "the 14th", but has a normal meeting heading (agent format
  // "YYYY-MM-DD HH:MM · …", here a meeting held on the 14th) and the word "benefits".
  const doc = [
    '# Atlas meetings',
    '',
    '## 2026-12-14 10:30 · Team meeting',
    '',
    '- Anna: backend migration is two weeks late, vendor changed pricing; evaluate Postgres self-hosted.',
    '- Someone disagreed: the managed service has benefits, about forty hours a month of ops work if we self-host.',
    '- One-week spike, Anna owns it, due Friday the 18th.',
    '- Carla: onboarding drop-off at step three (phone verification), about thirty percent.',
    '- Proposal: make phone verification optional, only required for payouts.',
    '- Offsite moved from March to April (date not sure, Carla will confirm).',
    '',
  ].join('\n');
  const s = score(f, doc);
  assert.deepEqual(s.missing.sort(), ['14', 'Ben'], `"Ben" and "14" are not in the compiled facts, but missing=${JSON.stringify(s.missing)}`);
  assert.equal(s.pass, false);

  const story = fx('story-character-en');
  const storyDoc = '# Jessica\n\n- Working title The Salt Road. Jessica, twenty-six, grew up in York. Cartographer: the plot is about maps that change by themselves.\n- Afraid of deep water since her older brother (about thirty) almost drowned and sank to the bottom when they were kids.\n- Left-handed; matters in chapter three when she signs the contract.\n';
  assert.ok(score(story, storyDoc).missing.includes('Tom'), 'the brother\'s name "Tom" was dropped; "bottom" must not count as Tom');
});

test('review: the words/spoken ratio does not count link URLs (source links are not compiled content)', () => {
  const f = fx('lookup-then-add-en');
  // A summary: 6 content words for 43 spoken words (ratio ~0.14, far under minRatio 0.3) ...
  const summary = '# Trip plan\n\n- Oktoberfest, Deutsches Museum, four nights\n';
  assert.equal(score(f, summary).pass, false);
  // ... plus one {AI: …} note with its source link. The {AI:} text is stripped from the ratio, but the URL
  // right after it is counted word by word, so the summary now "passes" the anti-summary check.
  const withLink = `${summary}- {AI: Oktoberfest 2026 runs 19 Sep to 4 Oct} [source](https://www.oktoberfest.de/en/information/service-for-visitors/opening-hours-and-dates)\n`;
  const s = score(f, withLink);
  assert.ok(s.ratio < f.minRatio, `ratio ${s.ratio.toFixed(2)} is inflated by URL path words`);
  assert.equal(s.pass, false);
});

test('review: the ratio ignores the "<!-- project / doc -->" separators runLive inserts between documents', () => {
  const f = fx('long-ramble-meeting-en');
  const content = '# Meetings\n\n- Anna: migration two weeks late, pricing.\n';
  // Exactly the format runLive() builds docsText with (scripts/eval-compile.js, the listProjects loop).
  const asRunLive = `\n\n<!-- Project Atlas team and planning / Meeting notes and decisions log -->\n${content}`;
  assert.equal(score(f, asRunLive).ratio, score(f, content).ratio, 'separator words are not document words');
});

test('review: mustHaveAINote requires the {AI: …} note itself to carry a source link (not any URL anywhere)', () => {
  const f = fx('lookup-then-add-en');
  const doc = [
    '# Trip plan',
    '',
    '- Our Munich trip at the end of September. We definitely want to see the Oktoberfest and the Deutsches Museum, and we stay four nights.',
    '- Hotel we booked: https://example.org/hotel-munich',
    '- {AI: Oktoberfest runs 19 September to 4 October}',
    '',
  ].join('\n');
  const s = score(f, doc);
  assert.equal(s.aiNoteOk, false, 'the AI note has no source; the only URL is the user\'s own hotel link');
});

test('review: minRatio 0 disables the ratio check (it is not silently replaced by 0.4)', () => {
  const f = { name: 'x', messages: ['we stay four nights and we also talk about a lot of other things that are not facts at all here'], mustContain: ['four nights'], minRatio: 0 };
  const s = score(f, '# Plan\n\n- four nights');
  assert.equal(s.pass, true, `minRatio: 0 was set, but pass=false at ratio ${s.ratio.toFixed(2)} (0 || 0.4 → 0.4)`);
});
