// The playset creator's workings (src/lib/typed.ts): pasted lines read into cards, and the
// manifest saved for typed cards. Every card here is made up.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PlaysetManifest } from '@backfire/protocol';
import { blankCard, groupCards, idFor, insertIndex, isEmpty, knownCategory, nextId, parseLines, problems, readableTotal, setCategory, typedManifest } from '../src/lib/typed.ts';

test('playset lines: "Category: detail | Name", or three fields', () => {
  const { cards, skipped } = parseLines('relationship', 'Kin: Second cousins\n\n  Office | Rival florists | Dana  \nRacket: Fences: stolen goods | Sam\nJust a detail', 1);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    cards.map((c) => [c.id, c.kind, c.title, c.detail, c.name]),
    [
      ['c1', 'relationship', 'Kin', 'Second cousins', undefined],
      ['c2', 'relationship', 'Office', 'Rival florists', 'Dana'],
      ['c3', 'relationship', 'Racket', 'Fences: stolen goods', 'Sam'],
      ['c4', 'relationship', undefined, 'Just a detail', undefined],
    ],
  );
});

test('Outcome lines: a sign, then Tilt category, text and value', () => {
  const { cards, skipped } = parseLines('outcome', '+ | Luck | A lucky break | 3\n− Trouble: The car stalls\nnegative | Fate | Rain | 12\nno sign here', 5);
  assert.deepEqual(
    cards.map((c) => [c.id, c.polarity, c.tilt]),
    [
      ['c5', 'positive', { category: 'Luck', text: 'A lucky break', value: 3 }],
      ['c6', 'negative', { category: 'Trouble', text: 'The car stalls', value: undefined }],
      ['c7', 'negative', { category: 'Fate', text: 'Rain', value: undefined }],
    ],
  );
  assert.equal(skipped.length, 1);
  assert.equal(skipped[0].line, 'no sign here');
});

test('a line ending in a colon names the category for the lines under it', () => {
  const text = 'Kin:\nStep-sisters | Ana\nSecond cousins\nOffice: Rival florists\nOld | partners | Bo\nRacket:\nFences: stolen goods';
  const { cards, skipped } = parseLines('relationship', text, 1);
  assert.deepEqual(skipped, []);
  assert.deepEqual(
    cards.map((c) => [c.title, c.detail, c.name]),
    [
      ['Kin', 'Step-sisters', 'Ana'],
      ['Kin', 'Second cousins', undefined],
      ['Office', 'Rival florists', undefined],
      ['Old', 'partners', 'Bo'],
      ['Fences', 'stolen goods', undefined],
    ],
  );
  const out = parseLines('outcome', 'Luck:\n+ A lucky break | 3\n− Rain\nneg | Fate | Storm | 2\nPossession: x\n+ | | Found it', 1);
  assert.deepEqual(
    out.cards.map((c) => [c.polarity, c.tilt]),
    [
      ['positive', { category: 'Luck', text: 'A lucky break', value: 3 }],
      ['negative', { category: 'Luck', text: 'Rain', value: undefined }],
      ['negative', { category: 'Fate', text: 'Storm', value: 2 }],
      ['positive', { category: 'Luck', text: 'Found it', value: undefined }],
    ],
  );
  assert.deepEqual(out.skipped.map((s) => s.line), ['Possession: x']);
});

test('the creator groups cards by category, whatever the case', () => {
  const cards = parseLines('need', 'Kin: a\noffice: b\nKIN: c\nd', 1).cards;
  cards.push(blankCard('object', 'c9'));
  const groups = groupCards(cards, 'need');
  assert.deepEqual(
    groups.map((g) => [g.key, g.name, g.items.map(({ c, i, n }) => [c.id, i, n])]),
    [
      ['c1', 'Kin', [['c1', 0, 1], ['c3', 2, 2]]],
      ['c2', 'office', [['c2', 1, 3]]],
      ['c4', '', [['c4', 3, 4]]],
    ],
  );
  const next = blankCard('need', 'c10');
  setCategory(next, ' kin ');
  assert.equal(insertIndex(cards, next), 3);
  assert.equal(insertIndex(cards, blankCard('letsNot', 'c11')), cards.length);
  assert.equal(knownCategory(cards, 'need', 'OFFICE '), 'office');
  assert.equal(knownCategory(cards, 'need', ' Money '), 'Money');
  // A card with only its category typed is an empty row and isn't saved.
  assert.ok(isEmpty(next));
  const outcome = blankCard('outcome', 'c12');
  setCategory(outcome, 'Luck');
  assert.equal(outcome.tilt?.category, 'Luck');
  assert.ok(isEmpty(outcome));
});

test('Aftermath lines: colour, a total the table can match, text', () => {
  const { cards, skipped } = parseLines('aftermath', 'blue | 6-7 | You walk away\nred 12+: Gone\ngreen | 1 | x\nblue | six | y\nred | | z', 1);
  assert.deepEqual(
    cards.map((c) => [c.colour, c.total, c.detail]),
    [
      ['blue', '6-7', 'You walk away'],
      ['red', '12+', 'Gone'],
    ],
  );
  assert.equal(skipped.length, 3);
  assert.ok(readableTotal('0') && readableTotal('2–3') && readableTotal('12 +'));
  assert.ok(!readableTotal('6 to 7') && !readableTotal(''));
});

test('saving: a valid manifest, empty cards dropped, ids kept, no pictures', () => {
  const outcomes = parseLines('outcome', '+ | Luck | Up | 1\n- | Luck | Down | 2', 1).cards;
  const aftermath = parseLines('aftermath', 'blue | 1-5 | Fine', 3).cards;
  const blank = { ...aftermath[0], id: 'c9', total: '', detail: '  ' };
  const m = typedManifest({ id: 'home-engine', title: '  Home Engine ', deck: 'engine', cards: [...outcomes, blank, ...aftermath], useNames: true });
  assert.ok(PlaysetManifest.safeParse(m).success);
  assert.equal(m.origin, 'typed');
  assert.equal(m.title, 'Home Engine');
  assert.deepEqual(m.cards.map((c) => [c.id, c.index]), [['c1', 0], ['c2', 1], ['c3', 2]]);
  assert.deepEqual(m.counts, { outcome: 2, aftermath: 1 });
  assert.ok(m.cards.every((c) => !c.front.image && !c.back.image));
  assert.equal(m.useNames, undefined);
});

test('what keeps a deck from being saved', () => {
  assert.deepEqual(problems('playset', '', []).map((p) => p.text), ['Give it a title.', 'Type at least one card.']);
  const aftermath = parseLines('aftermath', 'blue | 1-5 | Fine\nred | 6-7 | Bad', 1).cards;
  aftermath[0].total = 'one';
  aftermath[1].total = '';
  assert.deepEqual(problems('engine', 'X', aftermath), [{ text: 'An Engine deck needs Outcomes.' }, { text: '{n} Aftermath cards need a total like 0, 6-7 or 12+.', vars: { n: 2 } }]);
});

test('ids: from the title, unique, and the next free card id', () => {
  assert.equal(idFor('Smiłe Café!', []), 'smile-cafe');
  assert.equal(idFor('new', []), 'new-playset');
  assert.equal(idFor('Test', ['test', 'test-2']), 'test-3');
  assert.equal(idFor('!!!', []), 'playset');
  assert.equal(nextId([]), 'c1');
  assert.equal(nextId(parseLines('letsNot', 'a\nb\nc', 4).cards), 'c7');
});
