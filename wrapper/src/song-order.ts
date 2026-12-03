import type { Song } from '../../shared/types.js';

export type SongSort = 'addedAt' | 'title' | 'artist' | 'album';
export type SortDirection = 'asc' | 'desc';

export function sortSongs(
  songs: Song[],
  sortBy: SongSort,
  direction: SortDirection,
  language: string,
) {
  const compare = new Intl.Collator(language, { sensitivity: 'base' }).compare;
  const sign = direction === 'asc' ? 1 : -1;
  return [...songs].sort((a, b) => {
    const title = compare(a.title, b.title);
    switch (sortBy) {
      case 'addedAt':
        return sign * ((a.addedAt ?? 0) - (b.addedAt ?? 0) || a.id - b.id);
      case 'title':
        return sign * title || a.id - b.id;
      case 'artist':
        return (
          sign * compare(a.artists[0], b.artists[0]) || title || a.id - b.id
        );
      case 'album':
        if (!a.album || !b.album)
          return Number(!a.album) - Number(!b.album) || title || a.id - b.id;
        return sign * compare(a.album, b.album) || title || a.id - b.id;
    }
  });
}
