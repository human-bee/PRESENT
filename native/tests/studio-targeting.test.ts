import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reuseTimer } from '../src/voice/reuse-timer';
const tool = 'room_canvas';
const timer = { id: 'shape:abc', title: 'Review', durationMs: 120000, selected: false };
const t = { action: 'timer', seconds: 120 };
const ctx = { read: () => null, timers: () => [timer] };
test('match a clock by duration outside the current camera without intercepting new clocks', () => {
  assert.deepEqual(reuseTimer(tool,t,ctx),{
    action: 'timer',
    timerCommand: 'start',
    target: 'shape:abc',
  });
  const another={...t,newTimer:true};assert.equal(reuseTimer(tool,another,ctx),another);
  assert.equal(reuseTimer(tool, t, { ...ctx, timers: () => [] }), t);
  assert.deepEqual(reuseTimer(tool, { ...t, timerCommand: 'extend' }, ctx), { ...t, timerCommand: 'extend' });
});
test('ambiguous duration honors explicit selection, otherwise waits for clarification', () => {
  const candidates = [timer, { ...timer, id: 'shape:xyz' }];
  const view = { read: () => null, timers: () => candidates };
  assert.throws(() => reuseTimer(tool, t, view), /which timer/);
  candidates[1].selected = true;
  assert.equal(reuseTimer(tool, t, view).target, 'shape:xyz');
});

test('a spoken duration creates a running timer when no timer matches', async () => {
  assert.deepEqual(reuseTimer('room_canvas', {action:'timer',timerCommand:'start',seconds:300}, undefined), {action:'timer',seconds:300});
});
