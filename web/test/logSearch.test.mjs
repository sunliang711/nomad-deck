import assert from 'node:assert/strict';
import test from 'node:test';
import { computeLogSearch, wrapMatchIndex } from '../src/lib/logSearch.ts';

test('computeLogSearch returns plain text when query is empty', () => {
  const res = computeLogSearch('line1\nline2', '', { caseSensitive: false, filterLines: false });
  assert.equal(res.totalMatches, 0);
  assert.equal(res.matchedLines, 0);
  assert.deepEqual(res.segments, [{ text: 'line1\nline2', matchIndex: null }]);
});

test('computeLogSearch matches case-insensitively and counts lines and occurrences', () => {
  const res = computeLogSearch('INFO ok\nerror: Error here\nwarn', 'error', {
    caseSensitive: false,
    filterLines: false,
  });
  assert.equal(res.totalMatches, 2);
  assert.equal(res.matchedLines, 1);
  assert.deepEqual(
    res.segments.filter((s) => s.matchIndex !== null),
    [
      { text: 'error', matchIndex: 0 },
      { text: 'Error', matchIndex: 1 },
    ],
  );
  assert.equal(res.segments.map((s) => s.text).join(''), 'INFO ok\nerror: Error here\nwarn');
});

test('computeLogSearch honors caseSensitive and filterLines options', () => {
  const res = computeLogSearch('INFO ok\nerror: Error here\nERROR fatal\n', 'Error', {
    caseSensitive: true,
    filterLines: true,
  });
  assert.equal(res.totalMatches, 1);
  assert.equal(res.matchedLines, 1);
  assert.equal(res.segments.map((s) => s.text).join(''), 'error: Error here\n');
});

test('wrapMatchIndex cycles cleanly within bounds', () => {
  assert.equal(wrapMatchIndex(-1, 1, 0), -1);
  assert.equal(wrapMatchIndex(-1, 1, 3), 0);
  assert.equal(wrapMatchIndex(-1, -1, 3), 2);
  assert.equal(wrapMatchIndex(2, 1, 3), 0);
  assert.equal(wrapMatchIndex(0, -1, 3), 2);
});
