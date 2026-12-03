import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sortSongs, type SongSort } from '../wrapper/src/song-order.js';

test('collection sorting supports both directions and keeps unknown albums last', () => {
  const songs = [
    { id: 1, title: 'Echo', artists: ['Beta'] },
    {
      id: 2,
      title: 'Bravo',
      artists: ['Zebra', 'Alpha'],
      album: 'Indigo',
      addedAt: 2000,
    },
    {
      id: 3,
      title: 'Álpha',
      artists: ['Alpha'],
      album: 'Violet',
      addedAt: 1000,
    },
    { id: 4, title: 'Delta', artists: ['Beta'], addedAt: 1000 },
    { id: 5, title: 'Charlie', artists: ['Beta'] },
  ].map((song) => ({ ...song, videoId: String(song.id).padStart(11, '0') }));
  const cases: [SongSort, number[], number[]][] = [
    ['addedAt', [1, 5, 3, 4, 2], [2, 4, 3, 5, 1]],
    ['title', [3, 2, 5, 4, 1], [1, 4, 5, 2, 3]],
    ['artist', [3, 5, 4, 1, 2], [2, 5, 4, 1, 3]],
    ['album', [2, 3, 5, 4, 1], [3, 2, 5, 4, 1]],
  ];
  for (const [field, ascending, descending] of cases) {
    assert.deepEqual(
      sortSongs(songs, field, 'asc', 'en').map((song) => song.id),
      ascending,
    );
    assert.deepEqual(
      sortSongs(songs, field, 'desc', 'en').map((song) => song.id),
      descending,
    );
  }
  assert.deepEqual(
    songs.map((song) => song.id),
    [1, 2, 3, 4, 5],
  );
});
