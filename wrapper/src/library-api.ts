import { AppError } from '../../shared/errors.js';
import type { Song } from '../../shared/types.js';
import {
  id,
  object,
  playlistId,
  text,
  videoId,
} from '../../shared/validation.js';
import { LibraryStore } from './library.js';
import { MusicCatalog } from './catalog.js';

export interface LibraryHost {
  read(): Promise<string | null>;
  write(data: string, previous: string | null): Promise<void>;
  activateLocation?(
    token: string,
    data: string | null,
    previous: string | null,
  ): Promise<string>;
}
export interface LibraryRefreshResult {
  total: number;
  albumsAdded: number;
  unavailable: { song: Song; reason: string }[];
  unverified: number;
  albumErrors: number;
}

export class LibraryApi {
  private library?: LibraryStore;
  private previous: string | null = null;
  private blocked?: Error;
  private tail: Promise<unknown> = Promise.resolve();
  constructor(
    private host: LibraryHost,
    private catalog: MusicCatalog,
  ) {}
  request(path: string, method = 'GET', body?: unknown): Promise<unknown> {
    return this.enqueue(() => this.perform(path, method, body));
  }
  async refreshFromYouTube(
    signal: AbortSignal,
    onProgress: (completed: number, total: number) => void,
  ): Promise<LibraryRefreshResult> {
    const library = await this.enqueue(() => this.getLibrary());
    const songs = library.songs();
    const albums = new Map<string, string>();
    const unavailable = new Map<number, string>();
    let unverified = 0;
    let albumErrors = 0;
    let completed = 0;
    let next = 0;
    onProgress(0, songs.length);
    const worker = async () => {
      while (!signal.aborted && next < songs.length) {
        const song = songs[next++];
        const result = await this.catalog
          .availability(song.videoId)
          .catch(() => ({ status: 'unknown' }) as const);
        if (signal.aborted) return;
        if (result.status === 'unavailable')
          unavailable.set(song.id, result.reason);
        if (result.status === 'unknown') unverified++;
        if (!song.album) {
          try {
            const album = await this.catalog.album(song.videoId);
            if (album) albums.set(song.videoId, album);
          } catch {
            albumErrors++;
          }
        }
        if (!signal.aborted) onProgress(++completed, songs.length);
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(3, songs.length) }, worker),
    );
    const albumsAdded = await this.enqueue(async () => {
      signal.throwIfAborted();
      if ((await this.getLibrary()) !== library)
        throw new AppError(
          409,
          'The library changed during the refresh. Run it again.',
        );
      signal.throwIfAborted();
      if (!albums.size) return 0;
      const staged = new LibraryStore(library.snapshot());
      const updated = staged.fillMissingAlbums(albums);
      if (updated) await this.persist(staged);
      return updated;
    });
    return {
      total: songs.length,
      albumsAdded,
      unavailable: songs.flatMap((song) => {
        const reason = unavailable.get(song.id);
        return reason ? [{ song, reason }] : [];
      }),
      unverified,
      albumErrors,
    };
  }
  private enqueue<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.tail.then(operation);
    this.tail = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }
  private async perform(path: string, method: string, body: unknown) {
    const url = new URL(path, 'https://tagset.local');
    if (method === 'POST' && url.pathname === '/library/reload') {
      const previous = await this.host.read();
      const library = new LibraryStore(
        previous === null ? undefined : JSON.parse(previous),
      );
      this.library = library;
      this.previous = previous;
      this.blocked = undefined;
      return library.library();
    }
    if (method === 'PUT' && url.pathname === '/library/location') {
      const input = object(body);
      if (
        !this.host.activateLocation ||
        typeof input.token !== 'string' ||
        (input.library !== null && typeof input.library !== 'string')
      )
        throw new AppError(400, 'Invalid library location request.');
      if (input.library === null && !this.library) {
        this.previous = await this.host.read();
        this.library = new LibraryStore(
          this.previous === null ? undefined : JSON.parse(this.previous),
        );
      }
      const data =
        input.library === null
          ? JSON.stringify(this.library!.snapshot())
          : input.library;
      const library = new LibraryStore(JSON.parse(data));
      const previous = await this.host.activateLocation(
        input.token,
        input.library === null ? data : null,
        this.previous,
      );
      if (previous !== data)
        throw new AppError(
          409,
          'The folder library changed. Choose the folder again.',
        );
      this.library = library;
      this.previous = previous;
      this.blocked = undefined;
      return library.library();
    }
    const library = await this.getLibrary();
    if (method === 'GET') {
      if (url.pathname === '/library') return library.library();
      if (url.pathname === '/library/export') {
        if ((await this.host.read()) !== this.previous)
          throw new AppError(
            409,
            'The library changed outside TagSet. Reload it before exporting or sharing.',
          );
        return library.exportLibrary();
      }
      if (url.pathname === '/songs')
        return library.songs(
          url.searchParams.has('tagId')
            ? id(url.searchParams.get('tagId'))
            : undefined,
        );
      const song = /^\/songs\/(\d+)$/.exec(url.pathname);
      if (song) return library.details(id(song[1]));
      if (url.pathname === '/catalog/search')
        return this.catalog.search(
          url.searchParams.get('q') ?? {
            title: url.searchParams.get('title') ?? '',
            artist: url.searchParams.get('artist') ?? '',
            album: url.searchParams.get('album') ?? '',
          },
        );
      throw new AppError(404, 'Not found.');
    }
    const resetting = method === 'DELETE' && url.pathname === '/library';
    const staged = new LibraryStore(resetting ? undefined : library.snapshot());
    const result = resetting
      ? staged.library()
      : await this.mutate(staged, url.pathname, method, body);
    await this.persist(staged);
    return result;
  }
  private async getLibrary() {
    if (this.blocked) throw this.blocked;
    if (!this.library) {
      this.previous = await this.host.read();
      this.library = new LibraryStore(
        this.previous === null ? undefined : JSON.parse(this.previous),
      );
    }
    return this.library;
  }
  private async persist(staged: LibraryStore) {
    const data = JSON.stringify(staged.snapshot());
    if (new TextEncoder().encode(data).byteLength > 8 * 1024 * 1024)
      throw new AppError(
        400,
        'The library would exceed the 8 MiB storage limit. No changes were saved.',
      );
    try {
      await this.host.write(data, this.previous);
    } catch (error) {
      this.blocked = new Error(
        `The library could not be saved: ${error instanceof Error ? error.message : 'Storage failed.'} Reopen TagSet before editing again.`,
      );
      throw this.blocked;
    }
    this.previous = data;
    this.library = staged;
  }
  private async mutate(
    store: LibraryStore,
    path: string,
    method: string,
    body: unknown,
  ) {
    if (method === 'POST' && path === '/songs/batch')
      return store.editSongs(body);
    if (method === 'POST' && path === '/songs/import') {
      const video = videoId(object(body).url);
      const previous = store.findByVideoId(video);
      if (previous) return store.details(previous.id);
      const song = await this.catalog.lookup(video);
      return store.details(
        store.saveSong({
          ...song,
          url: `https://music.youtube.com/watch?v=${video}`,
        }),
      );
    }
    if (method === 'POST' && path === '/playlists/import') {
      const input = object(body),
        playlist = playlistId(input.url);
      return store.importPlaylist(
        await this.catalog.playlist(playlist),
        input.tagName === undefined
          ? undefined
          : text(input.tagName, 'Tag name'),
      );
    }
    if (method === 'POST' && path === '/library/import')
      return store.merge(body);
    if (method === 'POST' && path === '/songs')
      return store.details(store.saveSong(body));
    if (method === 'POST' && path === '/tags')
      return { id: store.createTag(body) };
    const song = /^\/songs\/(\d+)$/.exec(path),
      tag = /^\/tags\/(\d+)$/.exec(path);
    if (song && method === 'PUT')
      return store.details(store.saveSong(body, id(song[1])));
    if (song && method === 'DELETE') return store.deleteSong(id(song[1]));
    if (tag && method === 'PATCH') return store.updateTag(id(tag[1]), body);
    if (tag && method === 'DELETE') return store.deleteTag(id(tag[1]));
    const assignment = /^\/songs\/(\d+)\/tags\/(\d+)$/.exec(path);
    const edge = /^\/tags\/(\d+)\/children\/(\d+)$/.exec(path);
    if (['PUT', 'DELETE'].includes(method)) {
      if (assignment)
        return store.assign(
          id(assignment[1]),
          id(assignment[2]),
          method === 'PUT',
        );
      if (edge) return store.relate(id(edge[1]), id(edge[2]), method === 'PUT');
    }
    throw new AppError(404, 'Not found.');
  }
}
