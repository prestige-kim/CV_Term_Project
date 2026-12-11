import assert from 'node:assert/strict';
import test from 'node:test';
import { createMatchContinuity } from '../public/match-continuity.mjs';

const front = { id: 'graphic-shirt', photo: 'flat-front', strong: true };
const other = { id: 'other-shirt', photo: 'other-front', strong: true };
const weak = { ...front, strong: false };

function colorAt(lightness) {
  const lab = Array(48).fill(0);
  for (const bin of [lightness, 24, 40]) lab[bin] = 1;
  return lab;
}

function harness(options) {
  const continuity = createMatchContinuity(options);
  function step(nowMs, candidate = null, options = {}) {
    const result = {
      shirt: [100, 80, 300, 360], personTrackId: 1, trackId: 1,
      status: candidate ? 'candidate' : 'hold', continuityColor: colorAt(5),
      ...options.result,
    };
    return continuity.update({ result, nowMs, scopeId: 'catalog-a', sessionId: 'source-a', candidate, ...options.input });
  }
  function verify(candidate = front) {
    step(100, candidate);
    step(200, candidate);
    return step(300, candidate);
  }
  return { step, verify, reset: continuity.reset };
}

test('a first side view holds, then recent strong votes establish an anchor for the same track', () => {
  const { step } = harness();
  assert.equal(step(0).decision.mode, 'hold');
  assert.equal(step(100, front).decision.mode, 'hold');
  assert.equal(step(200, front).decision.mode, 'hold');
  const acquired = step(300, front);
  assert.equal(acquired.baseline.mode, 'verified');
  assert.equal(acquired.decision.mode, 'verified');

  const turned = step(600, null, { result: { continuityColor: colorAt(6) } });
  assert.equal(turned.baseline.mode, 'hold');
  assert.equal(turned.decision.mode, 'tracked');
  assert.equal(turned.decision.id, front.id);
  assert.equal(turned.decision.photo, front.photo);
  assert.equal(turned.decision.ageMs, 300);
});

test('time is measured from the latest direct match and similarity never renews it', () => {
  const { step, verify } = harness({ holdMs: 1000 });
  verify();
  assert.equal(step(800).decision.mode, 'tracked');
  assert.equal(step(950, front).decision.mode, 'verified');
  assert.equal(step(1500).decision.ageMs, 550);
  assert.equal(step(1949).decision.mode, 'tracked');
  const expired = step(1950);
  assert.equal(expired.decision.mode, 'hold');
  assert.equal(expired.decision.reason, 'expired');
  assert.equal(expired.decision.id, null);
  assert.equal(step(2050, front).decision.mode, 'hold');
});

test('a missing person or shirt, ambiguous detection, changed ID, new search, or new source clears the anchor', () => {
  const changes = [
    { result: { status: 'no_shirt', shirt: null } },
    { result: { status: 'multiple_people' } },
    { result: { personTrackId: 0 } },
    { result: { trackId: 2 } },
    { result: { personTrackId: 2 } },
    { input: { scopeId: 'new-search' } },
    { input: { sessionId: 'new-source' } },
  ];
  for (const update of changes) {
    const { step, verify } = harness();
    verify();
    assert.notEqual(step(450, null, update).decision.mode, 'tracked');
    assert.equal(step(550).decision.mode, 'hold');
  }
});

test('a different ORB candidate cancels the old match before the new candidate can be verified', () => {
  const { step, verify } = harness();
  verify();
  const competing = step(400, other);
  assert.equal(competing.decision.mode, 'hold');
  assert.equal(competing.decision.reason, 'different_candidate');
  assert.equal(step(500, other).decision.mode, 'hold');
  assert.equal(step(600, other).decision.id, other.id);
});

test('appearance passes in the baseline but cannot establish or renew continuity', () => {
  const appearance = harness();
  assert.equal(appearance.verify(weak).decision.mode, 'appearance');
  assert.equal(appearance.step(400).decision.mode, 'hold');
  const tracked = harness({ holdMs: 1000 });
  tracked.verify();
  assert.equal(tracked.step(1000, weak).decision.mode, 'tracked');
  assert.equal(tracked.step(1301).decision.mode, 'hold');
});

test('only directly verified frames supply frozen color references', () => {
  const { step, verify } = harness();
  verify();
  assert.equal(step(400, null, { result: { continuityColor: colorAt(7) } }).decision.mode, 'tracked');
  const shifted = step(500, null, { result: { continuityColor: colorAt(9) } });
  assert.equal(shifted.decision.reason, 'changed_color');
  assert.equal(step(600).decision.mode, 'hold');
  assert.equal(step(700, front).decision.mode, 'hold');
});

test('missing or invalid color fails closed and duplicate timestamps do not add a vote', () => {
  const { step } = harness();
  step(100, front);
  assert.equal(step(100, front).decision.reason, 'stale_frame');
  assert.equal(step(50, front).decision.reason, 'stale_frame');
  assert.equal(step(200, front).decision.mode, 'hold');
  assert.equal(step(300, front).decision.mode, 'verified');
  assert.equal(step(400, null, { result: { continuityColor: [0] } }).decision.reason, 'missing_color');
  assert.equal(step(500).decision.mode, 'hold');
});
