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
