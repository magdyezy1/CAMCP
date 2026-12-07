import {test} from 'node:test';
import assert from 'node:assert/strict';
import {assertRefused} from './helpers/assert-refused.mjs';
import {MirrorError} from '../dist/src/errors.js';
import {violationSet} from '../dist/src/violation-set.js';

// r25-error-paths item 1: a nested set's lone refusal (answered as the old throw, with no field) keeps its deep rule name when an outer set
// folds it into a multi-violation answer (seen on DV360: createdSites[0] instead of createdSites[0].urlOrAppId).
const refuse = () => {
  throw new MirrorError('INVALID_X', 'bad', {});
};
const nestedLone = (loneAsOld, deepField) => () => {
  const inner = violationSet('INVALID_X', [], loneAsOld);
  inner.rule(deepField, refuse);
  inner.done();
};
const caught = fn => {
  try {
    fn();
  } catch (e) {
    return e;
  }
  assert.fail('expected a refusal');
};

for (const loneAsOld of [true, false])
  test('a nested lone refusal keeps its deepest field in the outer multi answer (loneAsOld=' + loneAsOld + ')', () => {
    const outer = violationSet('INVALID_X');
    outer.rule('items[0]', nestedLone(loneAsOld, 'items[0].leaf'));
    outer.rule('other', refuse);
    const e = caught(() => outer.done());
    assertRefused(e, 'INVALID_X');
    assert.deepEqual(
      e.details.violations.map(v => v.field),
      ['items[0].leaf', 'other'],
    );
    assert.equal(e.details.field, 'items[0].leaf');
  });

test('a nested rule named relative to a list element keeps the element index (Tag Manager changeStatus under changes[0])', () => {
  const outer = violationSet('INVALID_X');
  outer.rule('changes[0]', nestedLone(true, 'changeStatus'));
  outer.rule('changes[1]', refuse);
  const e = caught(() => outer.done());
  assert.deepEqual(
    e.details.violations.map(v => v.field),
    ['changes[0].changeStatus', 'changes[1]'],
  );
});

test('a nested rule under a dotted parent keeps the parent path; a root label like body is no path', () => {
  const outer = violationSet('INVALID_X');
  outer.rule('data.attributes', nestedLone(true, 'name'));
  outer.rule('body', nestedLone(true, 'pagination'));
  outer.rule('data.type', refuse);
  const e = caught(() => outer.done());
  assert.deepEqual(
    e.details.violations.map(v => v.field),
    ['data.attributes.name', 'pagination', 'data.type'],
  );
});

// r25-creative-leftovers: the deep name is already under the outer one only at a path boundary; a sibling that merely starts with the outer name is not.
test('a deep name that only starts with the outer name (pageSize under page) is a nested name; a real path under it is kept as it is', () => {
  const outer = violationSet('INVALID_X');
  outer.rule('page', nestedLone(true, 'pageSize'));
  outer.rule('page2', nestedLone(true, 'page2.size'));
  outer.rule('rows', nestedLone(true, 'rows[0].id'));
  outer.rule('same', nestedLone(true, 'same'));
  outer.rule('other', refuse);
  const e = caught(() => outer.done());
  assert.deepEqual(
    e.details.violations.map(v => v.field),
    ['page.pageSize', 'page2.size', 'rows[0].id', 'same', 'other'],
  );
});

test('a nested lone refusal folded alone by an outer loneAsOld set still answers without a field', () => {
  const outer = violationSet('INVALID_X', [], true);
  outer.rule('items[0]', nestedLone(true, 'items[0].leaf'));
  const e = caught(() => outer.done());
  assertRefused(e, 'INVALID_X');
  assert.equal(e.details.field, undefined);
});
