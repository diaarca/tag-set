import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LibraryStore } from '../wrapper/src/library.js';

const songInput = (index: number, artists = ['Daft Punk']) => ({
  url: `https://music.youtube.com/watch?v=${String(index).padStart(11, '0')}`,
  title: `Song ${index}`,
  artists,
});

test('repeated merges remap IDs and preserve local edits, pins, and assignments', () => {
  const local = new LibraryStore();
  local.createTag({ name: 'Local only' });
  const song = local.saveSong({ ...songInput(1), title: 'Local title' });
  const favorites = local.createTag({ name: 'Favorites' });
  local.updateTag(favorites, { pinned: true });
  local.editSongs({ songIds: [song], action: 'remove-tag', tagId: favorites });

  const remote = new LibraryStore();
  const remoteFavorites = remote.createTag({ name: 'FAVORITES' });
  const first = remote.saveSong(songInput(1));
  const second = remote.saveSong(songInput(2, ['Guest']));
  remote.assign(first, remoteFavorites, true);
  remote.assign(second, remoteFavorites, true);
  const exported = remote.exportLibrary();
  const original = structuredClone(exported);

  assert.deepEqual(local.merge(exported), { imported: 1, existing: 1 });
  const merged = local.snapshot();
  assert.deepEqual(local.merge(exported), { imported: 0, existing: 2 });
  assert.deepEqual(local.snapshot(), merged);
  assert.deepEqual(exported, original);
  assert.equal(local.song(song).title, 'Local title');
  assert.equal(local.tags().find((tag) => tag.id === favorites)?.pinned, true);
  assert.deepEqual(
    local.songs(favorites).map((song) => song.videoId),
    [String(2).padStart(11, '0')],
  );
  assert.equal(local.songs().length, 2);
});

test('album and date survive edits and transfer while legacy song order stays intact', () => {
  const store = new LibraryStore();
  const first = store.saveSong({ ...songInput(1), title: 'Zulu' });
  const second = store.saveSong({ ...songInput(2), title: 'Alpha' });
  const legacy = store.exportLibrary();
  for (const song of legacy.songs) delete song.addedAt;
  const upgraded = new LibraryStore(legacy);
  upgraded.saveSong(
    { ...songInput(1), title: 'Zulu', album: ' Old album ' },
    first,
  );
  assert.equal(upgraded.song(first).addedAt, undefined);
  const third = upgraded.saveSong({ ...songInput(3), album: 'New album' });
  const addedAt = upgraded.song(third).addedAt;
  assert.ok(addedAt && addedAt > 0);
  upgraded.saveSong({ ...songInput(3), title: 'Edited title' }, third);
  assert.equal(upgraded.song(third).addedAt, addedAt);

  const restored = new LibraryStore();
  restored.merge(upgraded.exportLibrary());
  assert.deepEqual(restored.song(first), upgraded.song(first));
  assert.deepEqual(restored.song(second), upgraded.song(second));
  assert.deepEqual(restored.song(third), upgraded.song(third));
  assert.equal(restored.song(first).album, 'Old album');
  restored.saveSong({ ...songInput(3), album: '' }, third);
  assert.equal(restored.song(third).album, undefined);
  assert.equal(restored.song(third).addedAt, addedAt);
});

test('existing albums become tags and album assignments follow metadata changes', () => {
  const original = new LibraryStore();
  const first = original.saveSong(songInput(1));
  const second = original.saveSong(songInput(2));
  const legacy = { ...original.snapshot(), albumTagsInitialized: undefined };
  legacy.songs[0].album = 'Discovery';
  legacy.songs[1].album = 'discovery';

  const store = new LibraryStore(legacy);
  const album = store.tags().find((tag) => tag.album)!;
  assert.equal(album.name, 'Discovery');
  assert.equal(album.songCount, 2);

  const parent = store.createTag({ name: 'Favorites' });
  store.relate(parent, album.id, true);
  store.updateTag(album.id, { name: 'Renamed album', pinned: true });
  store.editSongs({ songIds: [first], action: 'remove-tag', tagId: album.id });
  const imported = new LibraryStore();
  imported.merge(store.exportLibrary());
  assert.equal(imported.tags().find((tag) => tag.album)?.name, 'Renamed album');
  const importedParent = imported
    .tags()
    .find((tag) => tag.name === 'Favorites')!;
  assert.deepEqual(
    imported.songs(importedParent.id).map((song) => song.id),
    [second],
  );

  store.saveSong({ ...songInput(2), album: 'New album' }, second);
  assert.equal(store.songs(parent).length, 0);
  assert.equal(store.song(first).album, 'Discovery');
  store.deleteTag(album.id);
  assert.equal(
    new LibraryStore(store.exportLibrary()).tags().filter((tag) => tag.album)
      .length,
    1,
  );
  store.deleteSong(second);
  assert.ok(!store.tags().some((tag) => tag.album));
});

test('bulk tag removal excludes inherited and artist membership without changing other songs or credits', () => {
  const store = new LibraryStore();
  const first = store.saveSong(songInput(1));
  const second = store.saveSong(songInput(2));
  const artist = store.tags()[0].id;
  const parent = store.createTag({ name: 'Parent' });
  const root = store.createTag({ name: 'Root' });
  store.relate(parent, artist, true);
  store.relate(root, parent, true);
  store.relate(root, artist, true);
  store.assign(first, parent, true);
  store.editSongs({ songIds: [first], action: 'remove-tag', tagId: parent });
  assert.deepEqual(
    store.songs(parent).map((song) => song.id),
    [second],
  );
  assert.equal(store.songs(root).length, 2); // The artist offers a separate path.
  assert.ok(
    !store.details(first).memberships.some((row) => row.tagId === parent),
  );
  store.editSongs({ songIds: [first], action: 'remove-tag', tagId: artist });
  assert.deepEqual(
    store.songs(artist).map((song) => song.id),
    [second],
  );
  assert.deepEqual(
    store.songs(root).map((song) => song.id),
    [second],
  );
  assert.deepEqual(store.song(first).artists, ['Daft Punk']);
  assert.equal(store.songs().length, 2);
  assert.equal(store.library().edges.length, 3);

  const restored = new LibraryStore(store.exportLibrary());
  assert.equal(restored.songs(root).length, 1);
  const imported = new LibraryStore();
  imported.createTag({ name: 'Unrelated' }); // IDs are remapped on import.
  imported.merge(restored.exportLibrary());
  const importedParent = imported
    .tags()
    .find((tag) => tag.name === 'Parent')!.id;
  assert.equal(imported.songs(importedParent).length, 1);
  restored.assign(first, artist, true); // Single-song add also clears an exclusion.
  assert.equal(restored.songs(artist).length, 2);
  assert.equal(restored.songs(parent).length, 1);
  restored.editSongs({ songIds: [first], action: 'add-tag', tagId: parent });
  assert.equal(restored.songs(parent).length, 2);
  store.merge(restored.exportLibrary());
  assert.equal(store.songs(parent).length, 1); // Pull preserves local exclusions.
  restored.deleteTag(parent);
  assert.ok(
    !restored.snapshot().assignments.some((row) => row.tagId === parent),
  );
});

test('nested and diamond-shaped inheritance deduplicates songs and preserves other sources', () => {
  const store = new LibraryStore();
  const first = store.saveSong(songInput(1));
  const second = store.saveSong(songInput(2, ['Other Artist']));
  const artist = store.tags().find((tag) => tag.name === 'Daft Punk')!.id;
  const atmosphere = store.createTag({ name: 'atmosphere' });
  const electronic = store.createTag({ name: 'electronic' });
  const french = store.createTag({ name: 'french' });
  store.relate(atmosphere, electronic, true);
  store.relate(atmosphere, french, true);
  store.relate(electronic, artist, true);
  store.relate(french, artist, true);
  store.assign(second, atmosphere, true);
  store.assign(first, atmosphere, true);
  assert.deepEqual(
    store.songs(atmosphere).map((song) => song.id),
    [first, second],
  );
  assert.equal(store.tags().find((tag) => tag.id === atmosphere)!.songCount, 2);
  const membership = store
    .details(first)
    .memberships.find((member) => member.tagId === atmosphere)!;
  assert.equal(membership.manual, true);
  assert.deepEqual(
    new Set(membership.inheritedVia),
    new Set([electronic, french]),
  );
  store.assign(first, atmosphere, false);
  store.relate(atmosphere, electronic, false);
  assert.deepEqual(
    store.songs(atmosphere).map((song) => song.id),
    [first, second],
  );
  store.relate(atmosphere, french, false);
  assert.deepEqual(
    store.songs(atmosphere).map((song) => song.id),
    [second],
  );
  assert.equal(store.tags().find((tag) => tag.id === atmosphere)!.songCount, 1);
  store.assign(second, atmosphere, false);
  assert.equal(store.tags().find((tag) => tag.id === atmosphere)!.songCount, 0);
});

test('attaching an artist tag restores its previously removed songs to the playlist', () => {
  const store = new LibraryStore();
  const first = store.saveSong(songInput(1));
  const second = store.saveSong(songInput(2, ['Other Artist']));
  const artist = store.tags().find((tag) => tag.name === 'Daft Punk')!.id;
  const other = store.tags().find((tag) => tag.name === 'Other Artist')!.id;
  const parent = store.createTag({ name: 'Parent' });
  store.assign(first, parent, true);
  store.relate(parent, other, true);
  store.editSongs({
    songIds: [first, second],
    action: 'remove-tag',
    tagId: parent,
  });

  const reloaded = new LibraryStore(store.snapshot());
  reloaded.relate(parent, artist, true);
  reloaded.relate(parent, other, true);
  assert.deepEqual(
    reloaded.songs(parent).map((song) => song.id),
    [first],
  );
  assert.deepEqual(
    reloaded.details(first).memberships.find((row) => row.tagId === parent),
    {
      tagId: parent,
      manual: false,
      artist: false,
      inheritedVia: [artist],
    },
  );

  store.merge(reloaded.exportLibrary());
  assert.equal(store.songs(parent).length, 0);
  reloaded.relate(parent, artist, false);
  assert.equal(reloaded.songs(parent).length, 0);
});

test('cycles are rejected atomically, including indirect and self links', () => {
  const store = new LibraryStore();
  const a = store.createTag({ name: 'A' });
  const b = store.createTag({ name: 'B' });
  const c = store.createTag({ name: 'C' });
  store.relate(a, b, true);
  store.relate(b, c, true);
  assert.throws(() => store.relate(c, a, true), /cycle/);
  assert.throws(() => store.relate(a, a, true), /cycle/);
  assert.equal(store.library().edges.length, 2);
  store.relate(a, b, true);
  assert.equal(store.library().edges.length, 2);
});

test('rename preserves IDs, memberships and pins; deleting a tag keeps songs and child tags', () => {
  const store = new LibraryStore();
  const song = store.saveSong(songInput(1));
  const child = store.tags()[0].id;
  const parent = store.createTag({ name: 'Parent' });
  const root = store.createTag({ name: 'Root' });
  store.relate(root, parent, true);
  store.relate(parent, child, true);
  store.updateTag(parent, { name: 'New name', pinned: true });
  assert.equal(store.tags()[0].id, parent);
  assert.equal(store.tags()[0].name, 'New name');
  assert.equal(store.tags()[0].songCount, 1);
  assert.throws(
    () => store.createTag({ name: ' new NAME ' }),
    /already exists/,
  );
  store.deleteTag(parent);
  assert.equal(store.song(song).id, song);
  assert.ok(store.tags().some((tag) => tag.id === child));
  assert.equal(store.library().edges.length, 0);
  assert.equal(store.songs(root).length, 0);
  assert.ok(
    !store.details(song).memberships.some((member) => member.tagId === parent),
  );
});

test('artist-generated assignments coexist with manual ones and artist credits survive tag deletion', () => {
  const store = new LibraryStore();
  const song = store.saveSong(
    songInput(1, ['Daft Punk', 'daft punk', 'Guest']),
  );
  assert.equal(store.song(song).artists.length, 2);
  const daft = store
    .tags()
    .find((tag) => tag.name.toLowerCase() === 'daft punk')!.id;
  store.assign(song, daft, true);
  store.saveSong(songInput(1, ['Guest']), song);
  const member = store
    .details(song)
    .memberships.find((member) => member.tagId === daft)!;
  assert.equal(member.manual, true);
  assert.equal(member.artist, false);
  const guest = store.tags().find((tag) => tag.name === 'Guest')!.id;
  store.updateTag(guest, { name: 'Collaborator' });
  assert.deepEqual(store.song(song).artists, ['Guest']);
  store.deleteTag(guest);
  store.saveSong({ ...songInput(1, ['Guest']), title: 'Changed title' }, song);
  assert.ok(!store.tags().some((tag) => tag.name === 'Guest'));
  assert.deepEqual(store.song(song).artists, ['Guest']);
  store.deleteSong(song);
  assert.equal(store.songs().length, 0);
  assert.ok(!store.tags().some((tag) => tag.id === daft));
});

test('legacy artist tags survive renaming and transfer until their last song is deleted', () => {
  const store = new LibraryStore();
  const created = store.createTag({ name: 'Genre' });
  const reused = store.createTag({ name: 'Guest' });
  const song = store.saveSong(songInput(1, ['Daft Punk', 'Guest']));
  const artist = store.tags().find((tag) => tag.name === 'Daft Punk')!.id;
  store.updateTag(artist, { name: 'Renamed artist' });
  store.relate(created, artist, true);
  const legacy = {
    ...store.snapshot(),
    tags: store
      .snapshot()
      .tags.map(({ id, name, pinned }) => ({ id, name, pinned })),
  };
  const loaded = new LibraryStore(legacy);
  assert.equal(loaded.tags().find((tag) => tag.id === created)!.artist, false);
  assert.equal(loaded.tags().find((tag) => tag.id === reused)!.artist, true);
  assert.equal(loaded.tags().find((tag) => tag.id === artist)!.artist, true);
  loaded.updateTag(artist, { pinned: true });
  const transferred = new LibraryStore();
  transferred.createTag({ name: 'Renamed artist' });
  transferred.merge(loaded.exportLibrary());
  const restored = new LibraryStore(transferred.snapshot());
  assert.deepEqual(
    restored.tags().map((tag) => [tag.name, tag.artist]),
    [
      ['Genre', false],
      ['Guest', true],
      ['Renamed artist', true],
    ],
  );
  assert.equal(restored.songs().length, 1);
  loaded.editSongs({ songIds: [song], action: 'delete' });
  assert.deepEqual(
    loaded.tags().map((tag) => tag.name),
    ['Genre'],
  );
  assert.deepEqual(loaded.snapshot().edges, []);
  assert.throws(
    () =>
      new LibraryStore({
        ...legacy,
        tags: [{ ...legacy.tags[0], artist: 'yes' }, ...legacy.tags.slice(1)],
      }),
    /artist tag state/,
  );
});

test('artist tags keep inherited or excluded songs and are pruned once detached', () => {
  const store = new LibraryStore();
  const first = store.saveSong(songInput(1, ['Solo']));
  const second = store.saveSong(songInput(2, ['Guest']));
  const solo = store.tags().find((tag) => tag.name === 'Solo')!.id;
  const guest = store.tags().find((tag) => tag.name === 'Guest')!.id;
  store.relate(solo, guest, true);
  store.editSongs({ songIds: [second], action: 'remove-tag', tagId: guest });
  store.deleteSong(first);
  assert.deepEqual(
    store.tags().map((tag) => [tag.name, tag.songCount]),
    [
      ['Guest', 0],
      ['Solo', 0],
    ],
  );
  store.assign(second, guest, true);
  assert.equal(store.songs(solo).length, 1);
  store.relate(solo, guest, false);
  assert.deepEqual(
    store.tags().map((tag) => tag.name),
    ['Guest'],
  );

  const snapshot = store.snapshot();
  snapshot.tags.push({
    id: snapshot.nextTagId++,
    name: 'Old empty artist',
    pinned: true,
    artist: true,
  });
  assert.deepEqual(new LibraryStore(snapshot).tags(), store.tags());
  store.saveSong(songInput(2, ['New artist']), second);
  // The explicit assignment still keeps Guest alive after editing the credits.
  store.assign(second, guest, false);
  assert.deepEqual(
    store.tags().map((tag) => tag.name),
    ['New artist'],
  );
});
