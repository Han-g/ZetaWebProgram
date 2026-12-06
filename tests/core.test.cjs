const test = require('node:test');
const assert = require('node:assert/strict');
const { parseRoom, hashText, MessageTracker } = require('../extension/src/core.js');

const message = (text, extra = {}) => ({ key: 'm1', stableId: true, role: 'assistant', text, status: 'unknown', ...extra });

test('room detection accepts explicit room routes and whitelisted query fields only', () => {
  assert.deepEqual(parseRoom('https://zeta-ai.io/ko/rooms/abc-123?token=secret'), { id: 'abc-123', source: 'pathname', confidence: 'candidate' });
  assert.equal(parseRoom('https://frame.pingpong.ai/?room_id=room_2').id, 'room_2');
  assert.equal(parseRoom('https://zeta-ai.io/#/rooms/room-3').source, 'hash.pathname');
  assert.equal(parseRoom('file:///D:/Study/ZetaWebProgram/demo/index.html#/rooms/demo-a').id, 'demo-a');
  assert.equal(parseRoom('https://zeta-ai.io/?characterId=abc&token=secret').id, null);
  assert.equal(parseRoom('https://zeta-ai.io/rooms/one?roomId=two').source, 'conflicting-candidates');
  assert.equal(parseRoom('https://zeta-ai.io/?roomId=one&roomId=two').id, null);
  assert.equal(parseRoom('https://zeta-ai.io/rooms/a%2Fb').id, null);
  assert.equal(parseRoom('javascript:alert(1)').id, null);
  assert.ok(!JSON.stringify(parseRoom('https://zeta-ai.io/?token=secret')).includes('secret'));
});

test('baseline remains unknown after quiet time and emits no new-message event', () => {
  const tracker = new MessageTracker();
  assert.deepEqual(tracker.ingest([message('existing')], { now: 0 }).events, []);
  const result = tracker.ingest([message('existing')], { now: 5000, generating: false });
  assert.equal(result.messages[0].state, 'unknown');
  assert.equal(result.events.length, 0);
});

test('streaming chunks share one revision and silence is only a candidate', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0 });
  let result = tracker.ingest([message('n')], { now: 100 });
  assert.equal(result.messages[0].version, 2);
  assert.equal(result.events[0].type, 'revision_candidate');
  result = tracker.ingest([message('ne')], { now: 200 });
  assert.equal(result.messages[0].version, 2);
  assert.equal(result.events[0].type, 'text_updated');
  result = tracker.ingest([message('new')], { now: 300 });
  assert.equal(result.messages[0].version, 2);
  result = tracker.ingest([message('new')], { now: 2500 });
  assert.equal(result.messages[0].state, 'settled_candidate');
  assert.equal(result.events[0].type, 'settled_candidate');
  assert.equal(tracker.ingest([message('new')], { now: 2600 }).events.length, 0);
});

test('long streaming pauses do not create revisions or completion', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('a', { status: 'streaming' })], { now: 0, generating: true });
  let result = tracker.ingest([message('a', { status: 'streaming' })], { now: 10000, generating: true });
  assert.equal(result.messages[0].state, 'updating');
  result = tracker.ingest([message('abc', { status: 'streaming' })], { now: 11000, generating: true });
  assert.equal(result.messages[0].version, 1);
});

test('generation end affects changed non-user messages only', () => {
  const tracker = new MessageTracker();
  const old = message('old', { key: 'old' });
  const user = message('hello', { key: 'user', role: 'user' });
  tracker.ingest([old, user, message('a')], { now: 0, generating: true });
  tracker.ingest([old, user, message('abc')], { now: 100, generating: true });
  const result = tracker.ingest([old, user, message('abc')], { now: 200, generating: false });
  assert.equal(result.messages[0].state, 'unknown');
  assert.equal(result.messages[1].state, 'unknown');
  assert.equal(result.messages[2].state, 'completion_candidate');
  assert.equal(result.events.filter(event => event.type === 'completion_candidate').length, 1);
});

test('unknown gaps preserve a generation and its version until a clear end', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0, generating: false });
  tracker.ingest([message('a')], { now: 100, generating: true });
  const gap = tracker.ingest([message('a')], { now: 4000, generating: null });
  assert.equal(gap.messages[0].state, 'updating');
  assert.ok(!gap.events.some(event => ['settled_candidate', 'generation_ended', 'completion_candidate'].includes(event.type)));
  const continued = tracker.ingest([message('ab')], { now: 4100, generating: true });
  assert.equal(continued.messages[0].version, 2);
  assert.equal(continued.events.some(event => event.type === 'generation_started'), false);
  const ended = tracker.ingest([message('ab')], { now: 6200, generating: false });
  assert.equal(ended.messages[0].state, 'completion_candidate');
  assert.equal(ended.events.filter(event => event.type === 'completion_candidate').length, 1);
  assert.equal(tracker.ingest([message('ab')], { now: 6300, generating: false }).events.length, 0);
});

test('explicit DOM completion is a signal and later revision increments once', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old', { status: 'complete' })], { now: 0 });
  const first = tracker.ingest([message('n', { status: 'streaming' })], { now: 10, action: { kind: 'regenerate', at: 5 } });
  assert.equal(first.messages[0].version, 2);
  assert.ok(first.messages[0].evidence.some(evidence => evidence.includes('재생성')));
  tracker.ingest([message('new', { status: 'streaming' })], { now: 20 });
  const done = tracker.ingest([message('new', { status: 'complete' })], { now: 30 });
  assert.equal(done.messages[0].version, 2);
  assert.equal(done.messages[0].state, 'complete_signal');
  assert.equal(done.events[0].type, 'completion_signal');
});

test('virtualized removal and remount does not mean deletion or revision', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('same')], { now: 0 });
  assert.equal(tracker.ingest([], { now: 100 }).events.length, 0);
  const result = tracker.ingest([message('same')], { now: 5000 });
  assert.equal(result.messages[0].version, 1);
  assert.equal(result.messages[0].state, 'unknown');
  assert.equal(result.events.length, 0);
});

test('unstable identities and duplicate keys never produce a replacement claim', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old', { stableId: false, role: 'unknown' })], { now: 0 });
  const result = tracker.ingest([message('changed', { stableId: false, role: 'unknown' })], { now: 3000 });
  assert.equal(result.messages[0].role, 'unknown');
  assert.equal(result.events[0].type, 'text_changed_unverified');
  assert.ok(result.messages[0].evidence.some(evidence => evidence.includes('불안정')));
  const duplicates = tracker.ingest([message('same'), message('other')], { now: 6000 });
  assert.equal(duplicates.messages.length, 1);
  assert.equal(duplicates.messages[0].stableId, false);
  assert.ok(duplicates.messages[0].evidence.some(evidence => evidence.includes('여러 요소')));
});

test('room reset loses earlier identity and record storage stays bounded', () => {
  const tracker = new MessageTracker({ maxRecords: 2 });
  tracker.reset('room-a');
  tracker.ingest([message('old')], { now: 0 });
  tracker.reset('room-b');
  const result = tracker.ingest([message('different')], { now: 100 });
  assert.equal(result.messages[0].version, 1);
  assert.equal(result.events.length, 0);
  tracker.ingest([message('two', { key: 'two' })], { now: 200 });
  tracker.ingest([message('three', { key: 'three' })], { now: 300 });
  assert.equal(tracker.records.size, 2);
});

test('diagnostic rows and event details do not contain conversation text', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('private phrase alpha')], { now: 0 });
  const result = tracker.ingest([message('private phrase beta')], { now: 3000 });
  assert.equal(result.messages[0].chars, 'private phrase beta'.length);
  assert.ok(!JSON.stringify(result).includes('private phrase'));
  assert.equal(hashText('동일한 말'), hashText('동일한 말'));
  assert.notEqual(hashText('동일한 말'), hashText('다른 말'));
});

const clickAction = (kind, at, extra = {}) => ({ id: `${kind}-${at}`, kind, at, targetKey: 'm1', source: 'click', ...extra });

test('existing complete attributes and stale complete attributes never invent a new completion', () => {
  const tracker = new MessageTracker();
  const initial = tracker.ingest([message('already finished', { status: 'complete' })], { now: 0 });
  assert.equal(initial.messages[0].state, 'unknown');
  assert.equal(initial.events.length, 0);
  const changed = tracker.ingest([message('new text under stale attribute', { status: 'complete' })], { now: 100 });
  assert.equal(changed.messages[0].state, 'updating');
  assert.equal(changed.events.some(event => event.type === 'completion_signal'), false);
  const quiet = tracker.ingest([message('new text under stale attribute', { status: 'complete' })], { now: 3000 });
  assert.equal(quiet.messages[0].state, 'settled_candidate');
  tracker.ingest([message('generating', { status: 'streaming' })], { now: 4000 });
  const fresh = tracker.ingest([message('generated', { status: 'complete' })], { now: 4500 });
  assert.equal(fresh.messages[0].state, 'complete_signal');
  assert.equal(fresh.events.filter(event => event.type === 'completion_signal').length, 1);
  assert.equal(tracker.ingest([message('generated', { status: 'complete' })], { now: 5000 }).events.length, 0);
});

test('two actual regeneration clicks create two versions even within one quiet window', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0 });
  const firstAction = clickAction('regenerate', 10);
  let result = tracker.ingest([message('a')], { now: 20, generating: true, action: firstAction });
  assert.equal(result.messages[0].version, 2);
  result = tracker.ingest([message('ab')], { now: 30, generating: true, action: firstAction });
  assert.equal(result.messages[0].version, 2);
  assert.equal(result.events.some(event => event.type === 'action_observed'), false);
  const nextAction = clickAction('regenerate', 40);
  result = tracker.ingest([message('c')], { now: 50, generating: true, action: nextAction });
  assert.equal(result.messages[0].version, 3);
  assert.equal(result.events.filter(event => event.type === 'revision_candidate').length, 1);
  assert.equal(result.events.filter(event => event.type === 'action_observed').length, 1);
  result = tracker.ingest([message('cd')], { now: 60, generating: true, action: nextAction });
  assert.equal(result.messages[0].version, 3);
});

test('a clicked action is attributed only to its target', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old'), message('other', { key: 'm2' })], { now: 0 });
  const result = tracker.ingest([message('old'), message('other changed', { key: 'm2' })],
    { now: 100, action: clickAction('edit', 10) });
  const revision = result.events.find(event => event.type === 'revision_candidate');
  assert.equal(revision.key, 'm2');
  assert.equal(revision.actionKind, null);
  assert.equal(result.messages[1].evidence.some(value => value.includes('작업 버튼')), false);
});

test('a clicked same-turn replacement links old and new IDs after delayed response', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old', { previousUserKey: 'user-1' })], { now: 0 });
  const action = clickAction('regenerate', 10);
  tracker.ingest([], { now: 20, generating: true, action });
  const result = tracker.ingest([message('new', { key: 'new-id', previousUserKey: 'user-1' })], { now: 20000, generating: true, action });
  assert.equal(result.messages[0].version, 2);
  assert.equal(result.messages[0].previousKey, 'm1');
  const replacement = result.events.find(event => event.type === 'replacement_candidate');
  assert.equal(replacement.previousKey, 'm1');
  assert.equal(replacement.key, 'new-id');
  const next = tracker.ingest([message('new complete', { key: 'new-id', previousUserKey: 'user-1' })], { now: 21000, generating: false, action });
  assert.equal(next.messages[0].version, 2);
  assert.equal(next.messages[0].state, 'completion_candidate');
  assert.equal(next.events.some(event => event.type === 'replacement_candidate'), false);
});

test('an ID change during an already linked generation keeps its version', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old', { previousUserKey: 'user-1' })], { now: 0 });
  const action = clickAction('regenerate', 10);
  const first = tracker.ingest([message('n', { previousUserKey: 'user-1' })], { now: 20, generating: true, action });
  assert.equal(first.messages[0].version, 2);
  const switched = tracker.ingest([message('new', { key: 'new-id', previousUserKey: 'user-1' })], { now: 30, generating: true, action });
  assert.equal(switched.messages[0].version, 2);
  assert.equal(switched.messages[0].previousKey, 'm1');
});

test('scrolling, missing turn links and ambiguous IDs do not establish a replacement', () => {
  const original = message('old', { previousUserKey: 'user-1' });
  const newRow = message('new', { key: 'new-id', previousUserKey: 'user-1' });
  const scenarios = [
    { action: null, rows: [newRow] },
    { action: { kind: 'regenerate', at: 10, source: 'manual', targetKey: 'm1' }, rows: [newRow] },
    { action: clickAction('regenerate', 10), rows: [{ ...newRow, previousUserKey: null }] },
    { action: clickAction('regenerate', 10), rows: [{ ...newRow, previousUserKey: 'other-user' }] },
    { action: clickAction('regenerate', 10), rows: [original, newRow] },
    { action: clickAction('regenerate', 10), rows: [newRow, { ...newRow, key: 'another-new' }] },
    { action: clickAction('regenerate', 10), rows: [newRow, { ...newRow }] },
    { action: clickAction('regenerate', 10), rows: [{ ...newRow, stableId: false }] },
    { action: clickAction('regenerate', 10), rows: [newRow], now: 130000 }
  ];
  for (const scenario of scenarios) {
    const tracker = new MessageTracker();
    tracker.ingest([original], { now: 0 });
    const result = tracker.ingest(scenario.rows, { now: scenario.now || 100, action: scenario.action });
    assert.equal(result.events.some(event => event.type === 'replacement_candidate'), false);
    assert.equal(result.messages.some(row => row.previousKey), false);
  }
});

test('one clicked replacement cannot claim another unrelated ID later', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old', { previousUserKey: 'user-1' })], { now: 0 });
  const action = clickAction('edit', 10);
  const first = tracker.ingest([message('edit', { key: 'edited', previousUserKey: 'user-1' })], { now: 20, action });
  assert.equal(first.messages[0].previousKey, 'm1');
  const later = tracker.ingest([message('unrelated', { key: 'later', previousUserKey: 'user-1' })], { now: 1000, action });
  assert.equal(later.messages[0].previousKey, null);
  assert.equal(later.events.some(event => event.type === 'replacement_candidate'), false);
});

test('stopping generation is not completion and a later actual regeneration can recover', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0 });
  tracker.ingest([message('partial', { status: 'streaming' })], { now: 100, generating: true });
  const stop = clickAction('stop', 150);
  const interrupted = tracker.ingest([message('partial', { status: 'complete' })], { now: 200, generating: false, action: stop });
  assert.equal(interrupted.messages[0].state, 'interrupted');
  assert.equal(interrupted.events.some(event => ['completion_signal', 'completion_candidate'].includes(event.type)), false);
  assert.equal(tracker.ingest([message('partial', { status: 'complete' })], { now: 5000 }).messages[0].state, 'interrupted');
  const action = clickAction('regenerate', 6000);
  const retry = tracker.ingest([message('retry', { status: 'streaming' })], { now: 6100, generating: true, action });
  assert.equal(retry.messages[0].state, 'updating');
  const completed = tracker.ingest([message('retry finished', { status: 'complete' })], { now: 6200, generating: false, action });
  assert.equal(completed.messages[0].state, 'complete_signal');
});

test('an unknown speaker is not promoted to an AI completion candidate', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('a', { role: 'unknown' })], { now: 0 });
  tracker.ingest([message('b', { role: 'unknown' })], { now: 100, generating: true });
  const result = tracker.ingest([message('b', { role: 'unknown' })], { now: 200, generating: false });
  assert.equal(result.messages[0].state, 'updating');
  assert.equal(result.events.some(event => event.type === 'completion_candidate'), false);
});

test('stop remains remembered when the target slide is temporarily absent', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0 });
  tracker.ingest([message('partial', { status: 'streaming' })], { now: 100, generating: true });
  tracker.ingest([], { now: 200, generating: false, action: clickAction('stop', 150) });
  const restored = tracker.ingest([message('partial', { status: 'complete' })], { now: 300 });
  assert.equal(restored.messages[0].state, 'interrupted');
  assert.equal(restored.events.some(event => ['completion_signal', 'completion_candidate'].includes(event.type)), false);
});

test('selecting an existing variant changes the version but does not claim regeneration', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('same text', { variantKey: 'slide-0', status: 'complete' })], { now: 0 });
  const selected = tracker.ingest([message('same text', { variantKey: 'slide-1', status: 'complete' })], { now: 100 });
  assert.equal(selected.messages[0].version, 2);
  assert.equal(selected.messages[0].state, 'variant_selected');
  assert.equal(selected.events[0].type, 'variant_selected');
  assert.equal(selected.events.some(event => event.type === 'revision_candidate' || event.type.startsWith('completion')), false);
  assert.equal(tracker.ingest([message('same text', { variantKey: 'slide-1', status: 'complete' })], { now: 5000 }).events.length, 0);
  const action = clickAction('regenerate', 6000);
  const regenerated = tracker.ingest([message('new answer', { variantKey: 'slide-2', status: 'streaming' })], { now: 6100, generating: true, action });
  assert.equal(regenerated.messages[0].version, 3);
  assert.equal(regenerated.events.some(event => event.type === 'revision_candidate'), true);
  assert.equal(regenerated.events.some(event => event.type === 'variant_selected'), false);
});

test('a newly scrolled-in completed row has no fresh completion evidence', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('existing')], { now: 0 });
  const result = tracker.ingest([message('history', { key: 'historical', status: 'complete' }), message('existing')], { now: 100 });
  assert.equal(result.events.some(event => event.type === 'completion_signal'), false);
  assert.notEqual(result.messages[0].state, 'complete_signal');
});

test('changing a historical AI row does not inherit the current generation completion', () => {
  const tracker = new MessageTracker();
  const old = text => message(text, { key: 'history' });
  tracker.ingest([old('old history'), message('old current')], { now: 0, generating: false });
  tracker.ingest([old('history remounted'), message('current partial')], { now: 100, generating: true });
  const ended = tracker.ingest([old('history remounted'), message('current partial')], { now: 2500, generating: false });
  assert.notEqual(ended.messages[0].state, 'completion_candidate');
  assert.equal(ended.messages[1].state, 'completion_candidate');
  assert.deepEqual(ended.events.filter(event => event.type === 'completion_candidate').map(event => event.key), ['m1']);
});

test('stop followed by an ambiguous idle gap and a quick clicked retry starts a fresh cycle', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0, generating: false });
  const first = clickAction('regenerate', 10);
  tracker.ingest([message('partial')], { now: 20, generating: true, action: first });
  const stop = clickAction('stop', 30);
  tracker.ingest([message('partial')], { now: 40, generating: null, action: stop });
  const retry = clickAction('regenerate', 50);
  const waiting = tracker.ingest([message('partial')], { now: 60, generating: null, action: retry });
  assert.equal(waiting.messages[0].state, 'interrupted');
  assert.equal(waiting.events.some(event => event.type === 'generation_started'), false);
  const running = tracker.ingest([message('retry')], { now: 70, generating: true, action: retry });
  assert.equal(running.messages[0].state, 'updating');
  assert.equal(running.messages[0].version, 3);
  assert.equal(running.events.filter(event => event.type === 'generation_started').length, 1);
  const continuing = tracker.ingest([message('retry complete')], { now: 80, generating: true, action: retry });
  assert.equal(continuing.messages[0].version, 3);
  assert.equal(continuing.events.some(event => event.type === 'generation_started'), false);
  const ended = tracker.ingest([message('retry complete')], { now: 2200, generating: false, action: retry });
  assert.equal(ended.messages[0].state, 'completion_candidate');
});

test('late tokens and renewed busy signals never clear a stopped answer without a new request', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0, generating: false });
  tracker.ingest([message('partial')], { now: 100, generating: true });
  const stop = clickAction('stop', 150);
  tracker.ingest([message('partial')], { now: 200, generating: null, action: stop });
  const observations = [
    { now: 300, generating: true, text: 'partial late token' },
    { now: 2400, generating: null, text: 'partial late token' },
    { now: 2500, generating: false, text: 'partial late token' },
    { now: 2600, generating: true, text: 'partial another late token' },
    { now: 4800, generating: false, text: 'partial another late token' }
  ];
  for (const { text, ...options } of observations) {
    const result = tracker.ingest([message(text)], { ...options, action: stop });
    assert.equal(result.messages[0].state, 'interrupted');
    assert.equal(result.events.some(event => ['completion_signal', 'completion_candidate'].includes(event.type)), false);
  }
});

test('a user turn at the end cannot cause an older AI answer to receive completion', () => {
  const tracker = new MessageTracker();
  tracker.ingest([message('old')], { now: 0, generating: false });
  tracker.ingest([message('partial')], { now: 100, generating: true });
  const user = message('next user turn', { key: 'user-next', role: 'user' });
  const ended = tracker.ingest([message('partial'), user], { now: 2500, generating: false });
  assert.equal(ended.events.some(event => event.type === 'completion_candidate'), false);
});
