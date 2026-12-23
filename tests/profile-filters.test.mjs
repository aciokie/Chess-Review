// Profile filters (upstream's lib/profile/filters.js — pure functions, ported with the profile
// data layer, stage 1). Upstream's gear-menu tests for the same module drive the profile
// workspace UI (openProfile/profileWorkspace) and arrive with the UI stage; the filter logic
// itself is locked here.
import test from 'node:test';
import assert from 'node:assert/strict';
import {filterRows, activeFilters, filterCount, opponentList, toggleExcluded, excludedFor, accountKey} from '../lib/profile/filters.js';

const row = (over = {}) => ({site: 'chesscom', opp: 'Someone', me: 'w', rated: true, n: 60, t: 1, ...over});

test('profile filters: colour, rated, short games and left-out players', () => {
  const rows = [row({id: 1}), row({id: 2, me: 'b'}), row({id: 3, rated: false}), row({id: 4, n: 19}), row({id: 5, opp: 'FriendFrank'}), row({id: 6, site: 'lichess', opp: 'friendfrank'})];
  const accounts = {chesscom: 'Tester', lichess: 'tester'};
  const ids = settings => filterRows(rows, settings, accounts).map(r => r.id);
  assert.deepEqual(ids({}), [1, 2, 3, 4, 5, 6], 'nothing chosen keeps every game');
  assert.deepEqual(ids({profileColor: 'b'}), [2]);
  assert.deepEqual(ids({profileRatedOnly: true}), [1, 2, 4, 5, 6]);
  assert.deepEqual(ids({profileSkipShort: true}), [1, 2, 3, 5, 6], 'under 10 moves is under 20 plies');
  const out = toggleExcluded({}, 'chesscom', 'Tester', 'FriendFrank', true);
  assert.deepEqual(out, {profileExcludedOpponents: {'chesscom:tester': ['friendfrank']}});
  assert.deepEqual(ids(out), [1, 2, 3, 4, 6], 'left out on one site only, any spelling');
  assert.equal(filterCount(activeFilters({...out, profileColor: 'w', profileSkipShort: true}, accounts)), 3);
  assert.equal(filterCount(activeFilters(out, {chesscom: 'someone-else'})), 0, 'each account keeps its own list');
  assert.deepEqual(toggleExcluded(out, 'chesscom', 'tester', 'friendfrank', false), {profileExcludedOpponents: {}});
  assert.deepEqual(excludedFor(out, 'chesscom', 'TESTER'), ['friendfrank']);
  assert.equal(accountKey('lichess', ' Bob '), 'lichess:bob');
});

test('profile filters: opponents are counted per site, latest spelling first', () => {
  const list = opponentList([row({opp: 'ann', t: 1}), row({opp: 'Ann', t: 5}), row({opp: 'bob', t: 2}), row({site: 'lichess', opp: 'ann', t: 3}), row({opp: ''})]);
  assert.deepEqual(list, [{site: 'chesscom', key: 'ann', name: 'Ann', games: 2}, {site: 'lichess', key: 'ann', name: 'ann', games: 1}, {site: 'chesscom', key: 'bob', name: 'bob', games: 1}]);
});