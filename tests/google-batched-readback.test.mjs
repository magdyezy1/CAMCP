import test from 'node:test';
import assert from 'node:assert/strict';
import {fixture, name, rename} from './helpers/google-batched-fixture.mjs';

/**
 * R2.5 M5, package r25-m5-readbacks (L2-11): a Google review of up to 25 operations reads its resources back with one GAQL request of
 * one resource type (an IN list of the names), and every operation keeps its own check, which compares only the fields its own operation
 * sent. A resource the answer leaves out is never verified. Every fixture is synthetic; nothing contacts Google.
 */
const checksById = receipt => new Map(receipt.checks.map(c => [c.resource_id, c]));

test('a review of 25 renames is read back with one request, and every ad group has its own verified check', async () => {
  const f = fixture(25);
  try {
    const receipt = await f.change(Array.from({length: 25}, (_, i) => rename(i)));
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 600));
    assert.equal(f.readBacks().length, 1, 'one read-back request for the 25 operations (it was 25)');
    assert.equal(f.readBacks()[0].names.length, 25);
    assert.equal(receipt.checks.length, 25);
    assert.ok(receipt.checks.every(c => c.status === 'verified' && c.resource_id));
    assert.deepEqual([...checksById(receipt).keys()].sort(), Array.from({length: 25}, (_, i) => name(i)).sort());
  } finally {
    f.store.close();
  }
});

test('operations that change different fields share the request, which selects both, and each is compared on its own fields only', async () => {
  const f = fixture(2);
  try {
    // The second ad group's bid is not what the first operation sent a bid for: only the name of the first is compared.
    f.differs.set(name(0), {cpcBidMicros: '9999999'});
    const receipt = await f.change([
      rename(0),
      {update: {resource_name: name(1), cpc_bid_micros: '2000000'}, update_mask: 'cpc_bid_micros'},
    ]);
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 600));
    const [read] = f.readBacks();
    assert.equal(f.readBacks().length, 1);
    assert.match(read.query, /ad_group\.name/);
    assert.match(read.query, /ad_group\.cpc_bid_micros/);
    const checks = checksById(receipt);
    assert.deepEqual(checks.get(name(0)).checked_fields, ['name']);
    assert.deepEqual(checks.get(name(1)).checked_fields, ['cpc_bid_micros']);
  } finally {
    f.store.close();
  }
});

test('a resource the shared answer leaves out is inconclusive and never verified; the others keep their own verified check', async () => {
  const f = fixture(4);
  try {
    f.left.add(name(2));
    const receipt = await f.change(Array.from({length: 4}, (_, i) => rename(i)));
    assert.equal(receipt.status, 'inconclusive', JSON.stringify(receipt).slice(0, 500));
    const checks = checksById(receipt);
    assert.equal(checks.get(name(2)).status, 'inconclusive');
    assert.equal(checks.get(name(2)).code, 'VERIFICATION_INCONCLUSIVE');
    for (const i of [0, 1, 3]) assert.equal(checks.get(name(i)).status, 'verified', String(i));
  } finally {
    f.store.close();
  }
});

test('one ad group that reads differently is not verified, and the others are, from the same one answer', async () => {
  const f = fixture(4);
  try {
    f.differs.set(name(1), {name: 'Someone else'});
    const receipt = await f.change(Array.from({length: 4}, (_, i) => rename(i)));
    assert.notEqual(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 500));
    const checks = checksById(receipt);
    assert.notEqual(checks.get(name(1)).status, 'verified');
    assert.deepEqual(checks.get(name(1)).changed_fields, ['/name']);
    for (const i of [0, 2, 3]) assert.equal(checks.get(name(i)).status, 'verified', String(i));
  } finally {
    f.store.close();
  }
});

test('a removal whose resource the shared answer leaves out reads as removed, beside a rename that is verified from the same answer', async () => {
  const f = fixture(3);
  try {
    const receipt = await f.change([rename(0), {remove: name(1)}]);
    assert.equal(receipt.status, 'verified', JSON.stringify(receipt).slice(0, 700));
    assert.equal(f.readBacks().length, 1);
    const checks = checksById(receipt);
    assert.equal(checks.get(name(0)).status, 'verified');
    assert.equal(checks.get(name(1)).status, 'verified');
    assert.deepEqual(checks.get(name(1)).checked_fields, ['status']);
  } finally {
    f.store.close();
  }
});
