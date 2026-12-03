import type {
  CatalogPlaylist,
  Library,
  Song,
  SongDetails,
  SongMembership,
  TagEdge,
} from '../../shared/types.js';
import { AppError } from '../../shared/errors.js';
import {
  artistNames,
  id,
  object,
  text,
  videoId,
} from '../../shared/validation.js';

interface StoredTag {
  id: number;
  name: string;
  pinned: boolean;
  artist: boolean;
}
interface Assignment {
  songId: number;
  tagId: number;
  origin: 'manual' | 'artist' | 'excluded';
}
export interface LibraryData {
  version: 1;
  nextSongId: number;
  nextTagId: number;
  songs: Song[];
  tags: StoredTag[];
  edges: TagEdge[];
  assignments: Assignment[];
}
const empty = (): LibraryData => ({
  version: 1,
  nextSongId: 1,
  nextTagId: 1,
  songs: [],
  tags: [],
  edges: [],
  assignments: [],
});
const order = (
  a: { id: number; title: string },
  b: { id: number; title: string },
) =>
  a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }) ||
  a.id - b.id;

function albumName(value: unknown) {
  if (value == null || (typeof value === 'string' && !value.trim()))
    return undefined;
  return text(value, 'Album name', 500);
}

function rows(
  input: Record<string, unknown>,
  key: string,
  limit: number,
): unknown[] {
  const value = input[key];
  if (!Array.isArray(value) || value.length > limit)
    throw new AppError(400, `Invalid library ${key}.`);
  return value;
}

export class LibraryStore {
  private data: LibraryData;
  constructor(value?: unknown) {
    if (value === undefined) {
      this.data = empty();
      return;
    }
    const input = object(value);
    if (input.version !== 1)
      throw new AppError(
        400,
        'This library format is not supported. Your existing file has not been changed.',
      );
    const songs = rows(input, 'songs', 50_000).map((value) => {
      const row = object(value);
      if (typeof row.videoId !== 'string' || !/^[\w-]{11}$/.test(row.videoId))
        throw new AppError(400, 'Invalid library song.');
      const album = albumName(row.album),
        addedAt = row.addedAt;
      if (
        addedAt !== undefined &&
        (typeof addedAt !== 'number' ||
          !Number.isSafeInteger(addedAt) ||
          addedAt <= 0 ||
          addedAt > 8.64e15)
      )
        throw new AppError(400, 'Invalid song addition date.');
      return {
        id: id(row.id),
        videoId: row.videoId,
        title: text(row.title, 'Title', 500),
        artists: artistNames(row.artists),
        ...(album !== undefined && { album }),
        ...(addedAt !== undefined && { addedAt }),
      };
    });
    const tags = rows(input, 'tags', 20_000).map((value) => {
      const row = object(value);
      if (typeof row.pinned !== 'boolean')
        throw new AppError(400, 'Invalid library pin state.');
      if (row.artist !== undefined && typeof row.artist !== 'boolean')
        throw new AppError(400, 'Invalid library artist tag state.');
      return {
        id: id(row.id),
        name: text(row.name, 'Tag name'),
        pinned: row.pinned,
        artist: row.artist === true,
      };
    });
    const songIDs = new Set(songs.map((song) => song.id));
    const tagIDs = new Set(tags.map((tag) => tag.id));
    if (
      songIDs.size !== songs.length ||
      tagIDs.size !== tags.length ||
      new Set(songs.map((song) => song.videoId)).size !== songs.length ||
      new Set(tags.map((tag) => tag.name.toLowerCase())).size !== tags.length
    )
      throw new AppError(400, 'The library contains duplicate songs or tags.');
    const edges = rows(input, 'edges', 100_000).map((value) => {
      const row = object(value);
      const edge = { parentId: id(row.parentId), childId: id(row.childId) };
      if (!tagIDs.has(edge.parentId) || !tagIDs.has(edge.childId))
        throw new AppError(
          400,
          'A library relationship references a missing tag.',
        );
      return edge;
    });
    const assignments = rows(input, 'assignments', 500_000).map((value) => {
      const row = object(value);
      const songId = id(row.songId),
        tagId = id(row.tagId);
      if (
        !songIDs.has(songId) ||
        !tagIDs.has(tagId) ||
        !['manual', 'artist', 'excluded'].includes(String(row.origin))
      )
        throw new AppError(400, 'Invalid library assignment.');
      return { songId, tagId, origin: row.origin as Assignment['origin'] };
    });
    const artistTags = new Set(
      assignments
        .filter((row) => row.origin === 'artist')
        .map((row) => row.tagId),
    );
    for (const tag of tags) tag.artist ||= artistTags.has(tag.id);
    const unique = <T>(values: T[], key: (value: T) => string) => [
      ...new Map(values.map((value) => [key(value), value])).values(),
    ];
    const next = (value: unknown, ids: Set<number>) => {
      let minimum = 1;
      for (const value of ids) minimum = Math.max(minimum, value + 1);
      if (!Number.isSafeInteger(minimum))
        throw new AppError(400, 'Library identifiers are out of range.');
      if (value === undefined) return minimum;
      const result = id(value);
      if (result < minimum)
        throw new AppError(400, 'Invalid library identifier counter.');
      return result;
    };
    this.data = {
      version: 1,
      songs,
      tags,
      edges: unique(edges, (edge) => `${edge.parentId}:${edge.childId}`),
      assignments: unique(
        assignments,
        (row) => `${row.songId}:${row.tagId}:${row.origin}`,
      ),
      nextSongId: next(input.nextSongId, songIDs),
      nextTagId: next(input.nextTagId, tagIDs),
    };
    this.assertAcyclic();
    this.pruneEmptyArtistTags();
  }
  snapshot(): LibraryData {
    return structuredClone(this.data);
  }
  exportLibrary() {
    return {
      version: 1,
      ...this.library(),
      assignments: structuredClone(this.data.assignments),
    };
  }
  private tag(tagId: number) {
    const tag = this.data.tags.find((tag) => tag.id === tagId);
    if (!tag) throw new AppError(404, 'Tag not found.');
    return tag;
  }
  song(songId: number) {
    const song = this.data.songs.find((song) => song.id === songId);
    if (!song) throw new AppError(404, 'Song not found.');
    return structuredClone(song);
  }
  findByVideoId(videoId: string) {
    const song = this.data.songs.find((song) => song.videoId === videoId);
    return song ? structuredClone(song) : undefined;
  }
  fillMissingAlbums(albums: ReadonlyMap<string, string>) {
    let updated = 0;
    for (const song of this.data.songs) {
      const album = albums.get(song.videoId);
      if (!song.album && album) {
        song.album = albumName(album);
        updated++;
      }
    }
    return updated;
  }
  private adjacency() {
    const result = new Map<number, number[]>();
    for (const edge of this.data.edges) {
      const children = result.get(edge.parentId) ?? [];
      children.push(edge.childId);
      result.set(edge.parentId, children);
    }
    return result;
  }
  private descendants(root: number, adjacency = this.adjacency()) {
    const found = new Set<number>(),
      pending = [root];
    while (pending.length) {
      const current = pending.pop()!;
      if (found.has(current)) continue;
      found.add(current);
      pending.push(...(adjacency.get(current) ?? []));
    }
    return found;
  }
  private assertAcyclic() {
    const degree = new Map(this.data.tags.map((tag) => [tag.id, 0]));
    for (const edge of this.data.edges)
      degree.set(edge.childId, degree.get(edge.childId)! + 1);
    const pending = [...degree]
      .filter(([, count]) => count === 0)
      .map(([id]) => id);
    const children = this.adjacency();
    let visited = 0;
    while (pending.length) {
      const current = pending.pop()!;
      visited++;
      for (const child of children.get(current) ?? []) {
        const count = degree.get(child)! - 1;
        degree.set(child, count);
        if (count === 0) pending.push(child);
      }
    }
    if (visited !== degree.size)
      throw new AppError(409, 'This relationship would create a tag cycle.');
  }
  private members(applyExclusions = true) {
    const members = new Map(
      this.data.tags.map((tag) => [tag.id, new Set<number>()]),
    );
    const parents = new Map<number, number[]>(),
      remaining = new Map(this.data.tags.map((tag) => [tag.id, 0]));
    const excluded = new Map<number, Set<number>>();
    for (const row of this.data.assignments) {
      if (row.origin === 'excluded') {
        if (!applyExclusions) continue;
        if (!excluded.has(row.tagId)) excluded.set(row.tagId, new Set());
        excluded.get(row.tagId)!.add(row.songId);
      } else members.get(row.tagId)!.add(row.songId);
    }
    for (const edge of this.data.edges) {
      const values = parents.get(edge.childId) ?? [];
      values.push(edge.parentId);
      parents.set(edge.childId, values);
      remaining.set(edge.parentId, remaining.get(edge.parentId)! + 1);
    }
    const pending = [...remaining]
      .filter(([, count]) => count === 0)
      .map(([id]) => id);
    while (pending.length) {
      const child = pending.pop()!;
      // Apply exclusions before propagating this tag's effective membership.
      for (const song of excluded.get(child) ?? [])
        members.get(child)!.delete(song);
      for (const parent of parents.get(child) ?? []) {
        for (const song of members.get(child)!) members.get(parent)!.add(song);
        const count = remaining.get(parent)! - 1;
        remaining.set(parent, count);
        if (count === 0) pending.push(parent);
      }
    }
    return members;
  }
  songs(tagId?: number): Song[] {
    if (tagId === undefined)
      return structuredClone(this.data.songs).sort(order);
    this.tag(tagId);
    const ids = this.members().get(tagId)!;
    return structuredClone(
      this.data.songs.filter((song) => ids.has(song.id)),
    ).sort(order);
  }
  tags() {
    const members = this.members();
    return this.data.tags
      .map((tag) => {
        const songCount = members.get(tag.id)!.size;
        return { ...tag, songCount };
      })
      .sort(
        (a, b) =>
          Number(b.pinned) - Number(a.pinned) ||
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) ||
          a.id - b.id,
      );
  }
  library(): Library {
    return {
      songs: this.songs(),
      tags: this.tags(),
      edges: structuredClone(this.data.edges),
    };
  }
  details(songId: number): SongDetails {
    const song = this.song(songId),
      memberships = new Map<number, SongMembership>();
    const member = (tagId: number) => {
      if (!memberships.has(tagId))
        memberships.set(tagId, {
          tagId,
          manual: false,
          artist: false,
          inheritedVia: [],
        });
      return memberships.get(tagId)!;
    };
    const assigned = this.data.assignments.filter(
      (row) => row.songId === songId,
    );
    for (const row of assigned)
      if (row.origin !== 'excluded') member(row.tagId)[row.origin] = true;
    const members = this.members();
    for (const edge of this.data.edges) {
      if (members.get(edge.childId)!.has(songId))
        member(edge.parentId).inheritedVia.push(edge.childId);
    }
    return {
      ...song,
      memberships: [...memberships.values()].filter((member) =>
        members.get(member.tagId)!.has(songId),
      ),
    };
  }
  private takeID(kind: 'nextSongId' | 'nextTagId') {
    const value = this.data[kind];
    if (!Number.isSafeInteger(value + 1))
      throw new AppError(400, 'Library identifiers are out of range.');
    this.data[kind]++;
    return value;
  }
  private ensureTag(name: string, artist = false) {
    const existing = this.data.tags.find(
      (tag) => tag.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      existing.artist ||= artist;
      return existing.id;
    }
    const id = this.takeID('nextTagId');
    this.data.tags.push({ id, name, pinned: false, artist });
    return id;
  }
  createTag(body: unknown) {
    const name = text(object(body).name, 'Tag name');
    if (
      this.data.tags.some(
        (tag) => tag.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw new AppError(409, 'A tag with that name already exists.');
    return this.ensureTag(name);
  }
  updateTag(tagId: number, body: unknown) {
    const tag = this.tag(tagId),
      input = object(body);
    if (input.name === undefined && input.pinned === undefined)
      throw new AppError(400, 'Provide a name or pin state.');
    const name =
      input.name === undefined ? tag.name : text(input.name, 'Tag name');
    if (
      this.data.tags.some(
        (other) =>
          other.id !== tagId && other.name.toLowerCase() === name.toLowerCase(),
      )
    )
      throw new AppError(409, 'A tag with that name already exists.');
    if (input.pinned !== undefined && typeof input.pinned !== 'boolean')
      throw new AppError(400, 'Pin state must be a boolean.');
    tag.name = name;
    if (typeof input.pinned === 'boolean') tag.pinned = input.pinned;
  }
  deleteTag(tagId: number) {
    this.tag(tagId);
    this.deleteTags(new Set([tagId]));
    this.pruneEmptyArtistTags();
  }
  private deleteTags(ids: Set<number>) {
    this.data.tags = this.data.tags.filter((tag) => !ids.has(tag.id));
    this.data.assignments = this.data.assignments.filter(
      (row) => !ids.has(row.tagId),
    );
    this.data.edges = this.data.edges.filter(
      (edge) => !ids.has(edge.parentId) && !ids.has(edge.childId),
    );
  }
  private pruneEmptyArtistTags() {
    const artists = this.data.tags.filter((tag) => tag.artist);
    if (!artists.length) return;
    const attached = this.members(false);
    const empty = artists.filter((tag) => !attached.get(tag.id)!.size);
    if (empty.length) this.deleteTags(new Set(empty.map((tag) => tag.id)));
  }
  saveSong(body: unknown, songId?: number) {
    const input = object(body),
      video = videoId(input.url),
      title = text(input.title, 'Title', 500),
      artists = artistNames(input.artists);
    const previous = songId === undefined ? undefined : this.song(songId);
    const album =
      input.album === undefined ? previous?.album : albumName(input.album);
    const addedAt = previous ? previous.addedAt : Date.now();
    const duplicate = this.data.songs.find(
      (song) => song.videoId === video && song.id !== songId,
    );
    if (duplicate)
      throw new AppError(
        409,
        'This song is already in your library.',
        duplicate.id,
      );
    const result = songId ?? this.takeID('nextSongId');
    this.data.songs = this.data.songs.filter((song) => song.id !== result);
    this.data.songs.push({
      id: result,
      videoId: video,
      title,
      artists,
      ...(album !== undefined && { album }),
      ...(addedAt !== undefined && { addedAt }),
    });
    if (
      !previous ||
      JSON.stringify(previous.artists) !== JSON.stringify(artists)
    ) {
      this.data.assignments = this.data.assignments.filter(
        (row) => row.songId !== result || row.origin !== 'artist',
      );
      for (const artist of artists)
        this.data.assignments.push({
          songId: result,
          tagId: this.ensureTag(artist, true),
          origin: 'artist',
        });
      if (previous) this.pruneEmptyArtistTags();
    }
    return result;
  }
  deleteSong(songId: number) {
    this.song(songId);
    this.deleteSongs(new Set([songId]));
  }
  private deleteSongs(songIds: Set<number>) {
    this.data.songs = this.data.songs.filter((song) => !songIds.has(song.id));
    this.data.assignments = this.data.assignments.filter(
      (row) => !songIds.has(row.songId),
    );
    this.pruneEmptyArtistTags();
  }
  editSongs(value: unknown) {
    const input = object(value);
    if (
      !Array.isArray(input.songIds) ||
      !input.songIds.length ||
      input.songIds.length > 50_000
    )
      throw new AppError(400, 'Select between 1 and 50,000 songs.');
    const songIds = new Set(input.songIds.map(id));
    const existing = new Set(this.data.songs.map((song) => song.id));
    if ([...songIds].some((id) => !existing.has(id)))
      throw new AppError(404, 'Song not found.');
    if (input.action === 'delete') {
      return this.deleteSongs(songIds);
    }
    if (!['add-tag', 'remove-tag'].includes(String(input.action)))
      throw new AppError(400, 'Invalid bulk song action.');
    const tagId = id(input.tagId);
    this.tag(tagId);
    this.data.assignments = this.data.assignments.filter(
      (row) =>
        !songIds.has(row.songId) ||
        row.tagId !== tagId ||
        row.origin === 'artist',
    );
    for (const songId of songIds)
      this.data.assignments.push({
        songId,
        tagId,
        origin: input.action === 'add-tag' ? 'manual' : 'excluded',
      });
    if (input.action === 'remove-tag') this.pruneEmptyArtistTags();
  }
  assign(songId: number, tagId: number, add: boolean) {
    this.song(songId);
    this.tag(tagId);
    this.data.assignments = this.data.assignments.filter(
      (row) =>
        row.songId !== songId ||
        row.tagId !== tagId ||
        (row.origin !== 'manual' && !(add && row.origin === 'excluded')),
    );
    if (add) this.data.assignments.push({ songId, tagId, origin: 'manual' });
    else this.pruneEmptyArtistTags();
  }
  relate(parentId: number, childId: number, add: boolean) {
    this.tag(parentId);
    this.tag(childId);
    if (add) {
      if (!this.addRelationship(parentId, childId)) return;
      if (
        !this.data.assignments.some(
          (row) => row.tagId === parentId && row.origin === 'excluded',
        )
      )
        return;
      const inherited = this.members().get(childId)!;
      this.data.assignments = this.data.assignments.filter(
        (row) =>
          row.tagId !== parentId ||
          row.origin !== 'excluded' ||
          !inherited.has(row.songId),
      );
      return;
    }
    this.data.edges = this.data.edges.filter(
      (edge) => edge.parentId !== parentId || edge.childId !== childId,
    );
    this.pruneEmptyArtistTags();
  }
  private addRelationship(parentId: number, childId: number) {
    if (
      this.data.edges.some(
        (edge) => edge.parentId === parentId && edge.childId === childId,
      )
    )
      return false;
    if (this.descendants(childId).has(parentId))
      throw new AppError(409, 'This relationship would create a tag cycle.');
    this.data.edges.push({ parentId, childId });
    return true;
  }
  importPlaylist(playlist: CatalogPlaylist, tagName?: string) {
    if (!playlist.tracks.length)
      throw new AppError(422, 'This playlist has no importable songs.');
    const tagId = this.ensureTag(text(tagName ?? playlist.title, 'Tag name'));
    let imported = 0,
      existing = 0;
    for (const track of playlist.tracks) {
      const previous = this.data.songs.find(
        (song) => song.videoId === track.videoId,
      );
      if (previous && !previous.album && track.album)
        previous.album = albumName(track.album);
      const songId =
        previous?.id ??
        this.saveSong({
          ...track,
          url: `https://music.youtube.com/watch?v=${track.videoId}`,
        });
      this.assign(songId, tagId, true);
      if (previous) existing++;
      else imported++;
    }
    return { tagId, imported, existing, skipped: playlist.skipped };
  }
  merge(value: unknown) {
    const incoming = new LibraryStore(value).snapshot();
    const songs = new Map<number, number>(),
      tags = new Map<number, number>(),
      existing = new Set<number>();
    // Older exports have song IDs but no dates and can be ordered by title.
    for (const track of incoming.songs.sort((a, b) => a.id - b.id)) {
      const previous = this.findByVideoId(track.videoId);
      if (previous) {
        songs.set(track.id, previous.id);
        existing.add(previous.id);
      } else {
        const id = this.takeID('nextSongId');
        songs.set(track.id, id);
        this.data.songs.push({ ...track, id });
      }
    }
    for (const tag of incoming.tags) {
      const previous = this.data.tags.find(
        (other) => other.name.toLowerCase() === tag.name.toLowerCase(),
      );
      const id = this.ensureTag(tag.name, tag.artist);
      tags.set(tag.id, id);
      if (!previous) this.tag(id).pinned = tag.pinned;
    }
    for (const row of incoming.assignments) {
      const songId = songs.get(row.songId)!,
        tagId = tags.get(row.tagId)!;
      if (row.origin !== 'manual' && existing.has(songId)) continue;
      if (
        !this.data.assignments.some(
          (other) =>
            other.songId === songId &&
            other.tagId === tagId &&
            other.origin === row.origin,
        )
      )
        this.data.assignments.push({ songId, tagId, origin: row.origin });
    }
    for (const edge of incoming.edges)
      this.addRelationship(tags.get(edge.parentId)!, tags.get(edge.childId)!);
    this.pruneEmptyArtistTags();
    return {
      imported: incoming.songs.length - existing.size,
      existing: existing.size,
    };
  }
}
