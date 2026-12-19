import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { LibraryStore } from '../wrapper/src/library.js';
import { LibraryApi, type LibraryHost } from '../wrapper/src/library-api.js';
import { MusicCatalog } from '../wrapper/src/catalog.js';
import { createLibraryStorage } from '../wrapper/desktop/storage.mjs';

const song = (index: number, artists = ['Daft Punk']) => ({
  url: `https://music.youtube.com/watch?v=${String(index).padStart(11, '0')}`,
  title: `Song ${index}`,
  artists,
});
function memoryHost(initial: string | null = null) {
  let value = initial,
    writes = 0,
    fail = false;
  const host: LibraryHost = {
    async read() {
      return value;
    },
    async write(data, previous) {
      if (fail) throw new Error('Disk full');
      assert.equal(previous, value);
      value = data;
      writes++;
    },
  };
  return {
    host,
    get value() {
      return value;
    },
    get writes() {
      return writes;
    },
    set fail(value: boolean) {
      fail = value;
    },
  };
}
const offlineCatalog = new MusicCatalog(async () => {
  throw new Error('Network unavailable');
});

test('refresh checks every song, reports explicit unavailability, and only fills missing albums', async () => {
  const original = new LibraryStore();
  for (const index of [1, 2, 3, 4, 5, 6])
    original.saveSong({
      ...song(index),
      ...(index === 2 && { album: 'My edited album' }),
    });
  const tagId = original.createTag({ name: 'Focus' });
  original.assign(1, tagId, true);
  const disk = memoryHost(JSON.stringify(original.snapshot()));
  const requested = new Set<number>();
  const albumLookups = new Set<number>();
  const catalog = new MusicCatalog(async (endpoint, { videoId }) => {
    const index = Number(videoId);
    if (endpoint === 'player') {
      requested.add(index);
      if (index === 4) throw new Error('Timed out');
      const failures: Partial<Record<number, [string, string]>> = {
        1: ['UNPLAYABLE', 'The page needs to be reloaded.'],
        3: ['ERROR', 'Video unavailable'],
        5: ['LOGIN_REQUIRED', 'Sign in to confirm you’re not a bot'],
        6: [
          'UNPLAYABLE',
          'The uploader has not made this video available in your country',
        ],
      };
      const [status, reason] = failures[index] ?? ['OK', undefined];
      return {
        playabilityStatus: { status, reason },
        videoDetails: { videoId },
      };
    }
    assert.equal(endpoint, 'next');
    albumLookups.add(index);
    if (index === 4) throw new Error('Timed out');
    const panelRow = (id: unknown) => ({
      playlistPanelVideoRenderer: {
        videoId: id,
        longBylineText: {
          runs: [
            {
              text: 'Catalog album',
              navigationEndpoint: {
                browseEndpoint: { browseId: 'MPREb_album' },
              },
            },
          ],
        },
      },
    });
    return [
      panelRow('other_song_'),
      ...(index === 1 ? [panelRow(videoId)] : []),
    ];
  });
  const client = new LibraryApi(disk.host, catalog);
  const progress: number[] = [];
  const report = await client.refreshFromYouTube(
    new AbortController().signal,
    (completed) => progress.push(completed),
  );
  assert.deepEqual(requested, new Set([1, 2, 3, 4, 5, 6]));
  assert.deepEqual(albumLookups, new Set([1, 3, 4, 5, 6]));
  assert.deepEqual(progress, [0, 1, 2, 3, 4, 5, 6]);
  assert.equal(report.albumsAdded, 1);
  assert.equal(report.unverified, 2);
  assert.equal(report.albumErrors, 1);
  assert.deepEqual(
    report.unavailable.map(({ song }) => song.id),
    [3, 6],
  );
  const expected = original.snapshot();
  expected.songs[0].album = 'Catalog album';
  const albumTagId = expected.nextTagId++;
  expected.tags.push({
    id: albumTagId,
    name: 'Catalog album',
    pinned: false,
    artist: false,
    album: true,
  });
  expected.assignments.push({
    songId: 1,
    tagId: albumTagId,
    origin: 'album',
  });
  assert.deepEqual(JSON.parse(disk.value!), expected);
  assert.equal(disk.writes, 1);
});

test('library refresh can be cancelled and a library change invalidates an in-progress scan', async () => {
  const original = new LibraryStore();
  original.saveSong(song(1));
  const disk = memoryHost(JSON.stringify(original.snapshot()));
  let markStarted!: () => void;
  const started = new Promise<void>((resolve) => (markStarted = resolve));
  let finishPlayer!: (value: unknown) => void;
  const player = new Promise<unknown>((resolve) => (finishPlayer = resolve));
  const catalog = new MusicCatalog((endpoint) => {
    if (endpoint === 'next') return Promise.resolve({});
    markStarted();
    return player;
  });
  const client = new LibraryApi(disk.host, catalog);
  const controller = new AbortController();
  const cancelled = client.refreshFromYouTube(controller.signal, () => {});
  const stale = client.refreshFromYouTube(
    new AbortController().signal,
    () => {},
  );
  await started;
  controller.abort();
  await client.request('/library', 'DELETE');
  finishPlayer({ playabilityStatus: { status: 'OK' } });
  await assert.rejects(cancelled, { name: 'AbortError' });
  await assert.rejects(stale, /library changed during the refresh/);
  assert.equal(disk.writes, 1);
  assert.deepEqual(new LibraryStore(JSON.parse(disk.value!)).songs(), []);
});

test('bulk edits persist once, validate every song, and preserve the library on write failure', async () => {
  const original = new LibraryStore();
  const first = original.saveSong(song(1));
  const second = original.saveSong(song(2));
  const tagId = original.createTag({ name: 'Focus' });
  const disk = memoryHost(JSON.stringify(original.snapshot()));
  const client = new LibraryApi(disk.host, offlineCatalog);
  const songIds = [first, second, first];
  await client.request('/songs/batch', 'POST', {
    songIds,
    action: 'add-tag',
    tagId,
  });
  assert.equal(disk.writes, 1);
  assert.equal(
    new LibraryStore(JSON.parse(disk.value!)).songs(tagId).length,
    2,
  );
  const before = disk.value;
  for (const body of [
    { songIds: [first, 999], action: 'delete' },
    { songIds: [], action: 'delete' },
    { songIds: [first], action: 'other' },
    { songIds: [first], action: 'remove-tag', tagId: 999 },
    { songIds: [false], action: 'delete' },
  ]) {
    await assert.rejects(client.request('/songs/batch', 'POST', body));
    assert.equal(disk.value, before);
    assert.equal(disk.writes, 1);
  }
  disk.fail = true;
  await assert.rejects(
    client.request('/songs/batch', 'POST', { songIds, action: 'delete' }),
    /Disk full/,
  );
  assert.equal(disk.value, before);
  const restarted = new LibraryApi(disk.host, offlineCatalog);
  disk.fail = false;
  await restarted.request('/songs/batch', 'POST', {
    songIds,
    action: 'remove-tag',
    tagId,
  });
  const removed = new LibraryStore(JSON.parse(disk.value!));
  assert.equal(removed.songs(tagId).length, 0);
  assert.equal(removed.songs().length, 2);
  await restarted.request('/songs/batch', 'POST', {
    songIds,
    action: 'delete',
  });
  const deleted = new LibraryStore(JSON.parse(disk.value!));
  assert.equal(deleted.songs().length, 0);
  assert.equal(deleted.snapshot().assignments.length, 0);
  assert.deepEqual(
    deleted.tags().map((tag) => tag.id),
    [tagId],
  );
});

test('library API serializes writes, persists a restart, and keeps saved data on failed writes', async () => {
  const disk = memoryHost(),
    client = new LibraryApi(disk.host, offlineCatalog);
  await Promise.all(
    ['one', 'two', 'three'].map((name) =>
      client.request('/tags', 'POST', { name }),
    ),
  );
  const saved = new LibraryStore(JSON.parse(disk.value!));
  assert.equal(saved.tags().length, 3);
  const reloaded = new LibraryApi(disk.host, offlineCatalog);
  assert.deepEqual(await reloaded.request('/library'), saved.library());
  disk.fail = true;
  await assert.rejects(client.request('/songs', 'POST', song(1)), /Disk full/);
  assert.equal(disk.writes, 3);
  assert.equal(new LibraryStore(JSON.parse(disk.value!)).songs().length, 0);
  disk.fail = false;
  await assert.rejects(
    client.request('/tags', 'POST', { name: 'four' }),
    /Reopen/,
  );
  assert.equal(disk.writes, 3);
});

test('library import merges without overwriting edits and rejects combined cycles atomically', async () => {
  const original = new LibraryStore();
  const first = original.saveSong(song(1));
  const parent = original.createTag({ name: 'parent' });
  const child = original.createTag({ name: 'child' });
  original.relate(parent, child, true);
  original.assign(first, child, true);
  original.updateTag(parent, { pinned: true });
  const incoming = new LibraryStore(original.exportLibrary());
  incoming.saveSong(
    { ...song(1), title: 'Remote title', artists: ['Another artist'] },
    first,
  );
  incoming.saveSong(song(2));
  const disk = memoryHost(JSON.stringify(original.snapshot()));
  const client = new LibraryApi(disk.host, offlineCatalog);
  await client.request('/library/import', 'POST', incoming.exportLibrary());
  const merged = new LibraryStore(JSON.parse(disk.value!));
  assert.equal(merged.song(first).title, 'Song 1');
  assert.deepEqual(merged.song(first).artists, ['Daft Punk']);
  assert.equal(merged.songs(parent).length, 1);
  assert.equal(merged.tags().find((tag) => tag.id === parent)!.pinned, true);
  const before = disk.value;
  const conflicting = new LibraryStore();
  const a = conflicting.createTag({ name: 'parent' }),
    b = conflicting.createTag({ name: 'child' });
  conflicting.relate(b, a, true);
  await assert.rejects(
    client.request('/library/import', 'POST', conflicting.exportLibrary()),
    /cycle/,
  );
  assert.equal(disk.value, before);
});

test('library reset persists an empty library and preserves saved data if writing fails', async () => {
  const original = new LibraryStore();
  const track = original.saveSong(song(1));
  const parent = original.createTag({ name: 'Pinned' });
  original.updateTag(parent, { pinned: true });
  const child = original.createTag({ name: 'Child' });
  original.relate(parent, child, true);
  original.assign(track, child, true);
  const before = JSON.stringify(original.snapshot());
  const disk = memoryHost(before);
  const client = new LibraryApi(disk.host, offlineCatalog);
  const empty = { songs: [], tags: [], edges: [] };
  assert.deepEqual(await client.request('/library', 'DELETE'), empty);
  assert.deepEqual(JSON.parse(disk.value!), new LibraryStore().snapshot());
  const restarted = new LibraryApi(disk.host, offlineCatalog);
  assert.deepEqual(await restarted.request('/library'), empty);
  await restarted.request('/songs', 'POST', song(2));
  assert.equal(((await restarted.request('/songs')) as unknown[]).length, 1);

  const failing = memoryHost(before);
  failing.fail = true;
  const failedClient = new LibraryApi(failing.host, offlineCatalog);
  await assert.rejects(failedClient.request('/library', 'DELETE'), /Disk full/);
  assert.equal(failing.value, before);
  assert.equal(failing.writes, 0);
});

test('unreadable or newer saved libraries are never replaced with an empty library', async () => {
  for (const raw of ['{broken', '{"version":2}', '{"version":1,"songs":[]}']) {
    const disk = memoryHost(raw),
      client = new LibraryApi(disk.host, offlineCatalog);
    await assert.rejects(client.request('/library'));
    await assert.rejects(client.request('/songs', 'POST', song(1)));
    assert.equal(disk.value, raw);
    assert.equal(disk.writes, 0);
  }
});

test('device JSON storage rejects stale writes and preserves the last complete library', async () => {
  await mkdir('.build', { recursive: true });
  const folder = await mkdtemp(join('.build', 'storage-'));
  try {
    const path = join(folder, 'library.json'),
      storage = createLibraryStorage(path);
    const first = JSON.stringify(new LibraryStore().snapshot());
    assert.equal(await storage.read(), null);
    await storage.write(first, null);
    await assert.rejects(storage.write('{broken', first));
    await assert.rejects(storage.write(first, null), /another window/);
    assert.equal(await readFile(path, 'utf8'), first);
    const client = new LibraryApi(storage, offlineCatalog);
    await client.request('/songs', 'POST', song(1));
    const parent = (await client.request('/tags', 'POST', {
      name: 'Pinned',
    })) as { id: number };
    await client.request(`/tags/${parent.id}`, 'PATCH', { pinned: true });
    await client.request(`/tags/${parent.id}/children/1`, 'PUT');
    const reloaded = new LibraryApi(createLibraryStorage(path), offlineCatalog);
    const snapshot = await reloaded.request('/library');
    assert.deepEqual(
      snapshot,
      new LibraryStore(JSON.parse((await storage.read())!)).library(),
    );
    const restored = new LibraryStore(JSON.parse((await storage.read())!));
    assert.equal(restored.tags()[0].pinned, true);
    assert.equal(restored.songs(parent.id).length, 1);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});

test('library catalog reads complete playlist continuations without importing recommendation rows', async () => {
  const row = (videoId: string, credits = true) => ({
    musicResponsiveListItemRenderer: {
      playlistItemData: { videoId },
      flexColumns: [
        {
          musicResponsiveListItemFlexColumnRenderer: {
            text: { runs: [{ text: 'Song' }] },
          },
        },
        {
          musicResponsiveListItemFlexColumnRenderer: {
            text: {
              runs: credits
                ? [
                    {
                      text: 'Artist',
                      navigationEndpoint: {
                        browseEndpoint: { browseId: 'UCartist' },
                      },
                    },
                    {
                      text: 'Playlist track album',
                      navigationEndpoint: {
                        browseEndpoint: { browseId: 'MPREb_album' },
                      },
                    },
                  ]
                : [],
            },
          },
        },
      ],
    },
  });
  let requests = 0;
  const catalog = new MusicCatalog(async (_endpoint, body) => {
    requests++;
    if (body.browseId)
      return {
        musicResponsiveHeaderRenderer: { title: { simpleText: 'Playlist' } },
        musicPlaylistShelfRenderer: {
          contents: [
            row('abcdefghijk'),
            {
              continuationItemRenderer: {
                continuationEndpoint: {
                  continuationCommand: { token: 'next-page' },
                },
              },
            },
          ],
        },
        nextContinuationData: { continuation: 'recommendations' },
      };
    assert.equal(body.continuation, 'next-page');
    return {
      onResponseReceivedActions: [
        {
          appendContinuationItemsAction: {
            targetId: 'PL123456789',
            continuationItems: [
              row('abcdefghijk'),
              row('lmnopqrstuv'),
              row('00000000000', false),
            ],
          },
        },
      ],
    };
  });
  const playlist = await catalog.playlist('PL123456789');
  assert.equal(requests, 2);
  assert.equal(playlist.tracks.length, 2);
  assert.equal(playlist.skipped, 1);
  const disk = memoryHost(),
    client = new LibraryApi(disk.host, catalog);
  await client.request('/songs', 'POST', {
    url: 'https://youtu.be/abcdefghijk',
    title: 'Edited title',
    artists: ['My artist'],
  });
  const result = await client.request('/playlists/import', 'POST', {
    url: 'https://music.youtube.com/playlist?list=PL123456789',
  });
  assert.deepEqual(result, { tagId: 2, imported: 1, existing: 1, skipped: 1 });
  const library = new LibraryStore(JSON.parse(disk.value!));
  assert.equal(library.song(1).title, 'Edited title');
  assert.deepEqual(library.song(1).artists, ['My artist']);
  assert.equal(library.song(1).album, 'Playlist track album');
  assert.equal(library.song(2).album, 'Playlist track album');
  assert.equal(
    library.tags().find((tag) => tag.name === 'Playlist')!.songCount,
    2,
  );
  await client.request('/songs/1', 'PUT', {
    url: 'https://youtu.be/abcdefghijk',
    title: 'Edited title',
    artists: ['My artist'],
    album: 'My album',
  });
  await client.request('/playlists/import', 'POST', {
    url: 'https://music.youtube.com/playlist?list=PL123456789',
  });
  const reimported = new LibraryStore(JSON.parse(disk.value!));
  assert.equal(reimported.songs().length, 2);
  assert.equal(reimported.song(1).album, 'My album');
});

test('catalog imports preserve artist credits and reject failures without saving', async () => {
  const track = {
    videoId: 'abcdefghijk',
    title: 'A collaboration',
    artists: ['First', 'Second'],
    album: 'Together',
  };
  const credits = [
    ...track.artists.map((text, index) => ({
      text,
      navigationEndpoint: { browseEndpoint: { browseId: `UC${index}` } },
    })),
    {
      text: track.album,
      navigationEndpoint: { browseEndpoint: { browseId: 'MPREb_together' } },
    },
  ];
  let mode = 'valid';
  const lookups: string[] = [];
  const disk = memoryHost();
  const client = new LibraryApi(
    disk.host,
    new MusicCatalog(async (endpoint, body) => {
      if (mode === 'offline') throw new Error('Network unavailable');
      if (endpoint === 'search')
        return {
          musicResponsiveListItemRenderer: {
            playlistItemData: { videoId: track.videoId },
            flexColumns: [
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { simpleText: track.title },
                },
              },
              {
                musicResponsiveListItemFlexColumnRenderer: {
                  text: { runs: credits },
                },
              },
            ],
          },
        };
      lookups.push(String(body.videoId));
      return {
        playlistPanelVideoRenderer: {
          videoId: mode === 'mismatch' ? 'lmnopqrstuv' : track.videoId,
          title: { simpleText: track.title },
          longBylineText: { runs: mode === 'no-credits' ? [] : credits },
        },
      };
    }),
  );
  assert.deepEqual(await client.request('/catalog/search?q=collaboration'), [
    track,
  ]);
  assert.deepEqual(await client.request('/catalog/search?album=together'), [
    track,
  ]);
  assert.deepEqual(await client.request('/catalog/search?artist=together'), []);
  await assert.rejects(
    client.request('/catalog/search?album=%20'),
    /Enter a song title, artist, or album/,
  );
  for (mode of ['offline', 'mismatch', 'no-credits']) {
    await assert.rejects(
      client.request('/songs/import', 'POST', {
        url: `https://youtu.be/${track.videoId}`,
      }),
    );
    assert.equal(disk.writes, 0);
  }
  mode = 'valid';
  const imported = await client.request('/songs/import', 'POST', {
    url: `https://youtu.be/${track.videoId}`,
  });
  const store = new LibraryStore(JSON.parse(disk.value!));
  assert.deepEqual(store.song(1).artists, track.artists);
  assert.equal(store.song(1).album, track.album);
  assert.deepEqual(
    store
      .tags()
      .filter((tag) => tag.artist)
      .map((tag) => tag.name),
    track.artists,
  );
  const albumTag = store.tags().find((tag) => tag.album)!;
  assert.equal(albumTag.name, track.album);
  assert.ok(
    store
      .details(1)
      .memberships.some(
        (member) => member.tagId === albumTag.id && member.album,
      ),
  );
  const count = lookups.length;
  assert.deepEqual(
    await client.request('/songs/import', 'POST', {
      url: `https://youtu.be/${track.videoId}`,
    }),
    imported,
  );
  assert.equal(lookups.length, count);
});

test('an empty playlist never creates a tag or writes the library', async () => {
  const disk = memoryHost();
  const catalog = new MusicCatalog(async () => ({
    musicResponsiveHeaderRenderer: { title: { simpleText: 'Empty' } },
    musicPlaylistShelfRenderer: { contents: [] },
  }));
  const client = new LibraryApi(disk.host, catalog);
  await assert.rejects(
    client.request('/playlists/import', 'POST', {
      url: 'https://music.youtube.com/playlist?list=PLabcdefghijk',
    }),
    /no importable songs/,
  );
  assert.equal(disk.writes, 0);
  assert.deepEqual(await client.request('/library'), {
    songs: [],
    tags: [],
    edges: [],
  });
});
