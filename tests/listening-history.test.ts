import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ListeningHistory,
  listeningRecap,
} from '../wrapper/src/listening-history.js';

const first = {
  videoId: '00000000001',
  title: 'First song',
  artists: ['Artist', 'Guest'],
  album: 'Album',
};
const second = {
  videoId: '00000000002',
  title: 'Second song',
  artists: ['Artist'],
};

test('recap ranks actual listening time within an inclusive local date range', () => {
  const history = new ListeningHistory(null);
  const midnight = new Date(2026, 11, 19).getTime();
  history.observe(first, 'load1', 18, midnight - 500);
  history.observe(first, 'load1', 19, midnight + 500);
  history.observe(first, 'load1', 20, midnight + 1500);
  history.stop();
  history.observe(second, 'load2', 100, midnight + 10_000);
  history.observe(second, 'load2', 103, midnight + 13_000);
  const saved = new ListeningHistory(history.serialize()).serialize();

  assert.equal(listeningRecap(saved, '2026-12-18', '2026-12-18').time, 500);
  const recap = listeningRecap(saved, '2026-12-19', '2026-12-19');
  assert.equal(recap.time, 4500);
  assert.equal(recap.songCount, 2);
  assert.equal(recap.artistCount, 2);
  assert.deepEqual(
    recap.songs.map((song) => [song.title, song.time]),
    [
      ['Second song', 3000],
      ['First song', 1500],
    ],
  );
  assert.deepEqual(recap.artists, [
    ['Artist', 4500],
    ['Guest', 1500],
  ]);
  assert.deepEqual(recap.albums, [['Album', 1500]]);
  assert.equal(listeningRecap(saved, '2027-01-01', '2027-12-31').time, 0);
});

test('recap excludes stalled positions, seeks, pauses, and gaps between loads', () => {
  const history = new ListeningHistory(null);
  const start = new Date(2026, 11, 19, 12).getTime();
  for (const [seconds, position, token] of [
    [0, 0, 'load1'],
    [1, 0, 'load1'],
    [2, 60, 'load1'],
    [3, 61, 'load1'],
    [4, 5, 'load1'],
    [24, 25, 'load1'],
    [25, 26, 'load2'],
  ] as const) {
    history.observe(first, token, position, start + seconds * 1000);
  }
  history.stop();
  history.observe(first, 'load2', 27, start + 26_000);
  assert.equal(
    listeningRecap(history.serialize(), '2026-12-19', '2026-12-19').time,
    1000,
  );
  assert.throws(
    () => new ListeningHistory('{"version":1,"days":[]}'),
    /could not be read/,
  );
});

test('sharing merges independent playback and repeated snapshots without double counting', () => {
  const start = new Date(2026, 11, 19, 12).getTime();
  const a = new ListeningHistory(null, 'device-a');
  a.observe(first, 'a', 0, start);
  a.observe(first, 'a', 1, start + 1000);
  const shared = a.serialize();
  const b = new ListeningHistory(shared, 'device-b');
  b.observe(first, 'b', 0, start);
  b.observe(first, 'b', 2, start + 2000);
  a.observe(first, 'a', 3, start + 3000);
  a.merge(b.serialize());
  a.merge(shared);
  a.merge(b.serialize());
  b.merge(a.serialize());
  for (const raw of [a.serialize(), b.serialize()]) {
    assert.equal(listeningRecap(raw, '2026-12-19', '2026-12-19').time, 5000);
    assert.equal(new ListeningHistory(raw).serialize(), raw);
  }
});

test('legacy history survives migration and overlapping old snapshots are not counted twice', () => {
  const raw = JSON.stringify({
    version: 1,
    tracks: { [first.videoId]: first },
    days: { '2026-12-19': { [first.videoId]: 1000 } },
  });
  const history = new ListeningHistory(raw, 'new-playback');
  const start = new Date(2026, 11, 19, 12).getTime();
  history.observe(second, 'a', 0, start);
  history.observe(second, 'a', 2, start + 2000);
  history.merge(raw);
  history.merge(history.serialize());
  assert.equal(
    listeningRecap(history.serialize(), '2026-12-19', '2026-12-19').time,
    3000,
  );
  const invalid = JSON.parse(history.serialize());
  invalid.sources['new-playback']['2026-12-19'][second.videoId] = 9000;
  assert.throws(
    () => history.merge(JSON.stringify(invalid)),
    /could not be read/,
  );
  assert.equal(
    listeningRecap(history.serialize(), '2026-12-19', '2026-12-19').time,
    3000,
  );
});
