// lib/import-request.js is the one AbortSignal every page→Library import races against
// (tab read, network fetch, engine search). These lock the cancellation/timeout contract:
// a canceled import rejects as AbortError/IMPORT_CANCELLED (or with the parent's reason),
// an over-budget import rejects as IMPORT_TIMEOUT, and dispose() must leave no live timer
// or parent listener behind. Budgets are driven through Node's mock timers, never wall clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import {importError, checkImport, waitImport, createImportRequest} from '../lib/import-request.js';

test('importError is an AbortError carrying a code', () => {
  const d = importError();
  assert.equal(d.message, 'Import canceled.');
  assert.equal(d.name, 'AbortError');
  assert.equal(d.code, 'IMPORT_CANCELLED');
  const c = importError('boom', 'IMPORT_TIMEOUT');
  assert.equal(c.message, 'boom');
  assert.equal(c.code, 'IMPORT_TIMEOUT');
});

test('checkImport only throws for an aborted signal, with its reason when there is one', () => {
  assert.doesNotThrow(() => checkImport(undefined));
  const live = new AbortController();
  assert.doesNotThrow(() => checkImport(live.signal));
  const reason = importError('gone', 'IMPORT_TIMEOUT');
  const dead = new AbortController();
  dead.abort(reason);
  assert.throws(() => checkImport(dead.signal), err => err === reason);
  const plain = new AbortController();
  plain.abort();
  assert.throws(() => checkImport(plain.signal));
});

test('waitImport passes a settled promise through when there is no signal', async () => {
  assert.equal(await waitImport(Promise.resolve(7), undefined), 7);
  await assert.rejects(waitImport(Promise.reject(new Error('fetch failed')), null), /fetch failed/);
});

test('waitImport resolves with the value and a later abort changes nothing', async () => {
  const c = new AbortController();
  const raced = waitImport(Promise.resolve('done'), c.signal);
  assert.equal(await raced, 'done');
  c.abort(); // the abort listener must already be removed: no crash, no rejection
  await Promise.resolve();
});

test('waitImport rejects the moment the signal aborts, with the abort reason', async () => {
  const c = new AbortController();
  let settle;
  const raced = waitImport(new Promise(resolve => { settle = resolve; }), c.signal);
  c.abort(importError('tab closed'));
  await assert.rejects(raced, err => err.name === 'AbortError' && err.message === 'tab closed');
  settle('too late'); // resolving the underlying promise after the abort must stay harmless
  await Promise.resolve();
});

test('waitImport rejects immediately for an already-aborted signal', async () => {
  const c = new AbortController();
  c.abort(importError('already'));
  await assert.rejects(waitImport(Promise.resolve(1), c.signal), /already/);
});

test('createImportRequest: cancel() aborts with IMPORT_CANCELLED', () => {
  const req = createImportRequest(undefined);
  assert.equal(req.signal.aborted, false);
  req.cancel();
  assert.equal(req.signal.aborted, true);
  assert.equal(req.signal.reason.code, 'IMPORT_CANCELLED');
  req.dispose();
});

test('createImportRequest: the budget timer aborts with IMPORT_TIMEOUT at exactly the budget', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const req = createImportRequest(undefined, 5000);
  assert.equal(req.signal.aborted, false);
  t.mock.timers.tick(4999);
  assert.equal(req.signal.aborted, false, 'one millisecond early must not fire');
  t.mock.timers.tick(1);
  assert.equal(req.signal.aborted, true);
  assert.equal(req.signal.reason.code, 'IMPORT_TIMEOUT');
  assert.match(req.signal.reason.message, /took too long/);
  req.dispose();
});

test('createImportRequest: a parent abort propagates with the parent reason', () => {
  const parent = new AbortController();
  const req = createImportRequest(parent.signal, 60000);
  const reason = importError('navigation away');
  parent.abort(reason);
  assert.equal(req.signal.aborted, true);
  assert.equal(req.signal.reason, reason);
  req.dispose();
});

test('createImportRequest: an already-aborted parent aborts at creation and sets no timer', () => {
  const parent = new AbortController();
  parent.abort(importError('before'));
  const req = createImportRequest(parent.signal, 60000);
  assert.equal(req.signal.aborted, true);
  assert.equal(req.signal.reason.message, 'before');
  req.dispose(); // must not throw on the unset timer
});

test('createImportRequest: dispose() clears the budget timer and detaches from the parent', t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const parent = new AbortController();
  const req = createImportRequest(parent.signal, 5000);
  req.dispose();
  t.mock.timers.tick(60000);
  parent.abort(importError('late'));
  assert.equal(req.signal.aborted, false, 'a disposed request must never abort');
});

test('waitImport + createImportRequest: a canceled request rejects the raced work', async t => {
  t.mock.timers.enable({apis: ['setTimeout']});
  const req = createImportRequest(undefined, 60000);
  let settle;
  const raced = waitImport(new Promise(resolve => { settle = resolve; }), req.signal);
  req.cancel();
  await assert.rejects(raced, err => err.name === 'AbortError' && err.code === 'IMPORT_CANCELLED');
  settle('ignored');
  req.dispose();
});