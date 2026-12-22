import { usePreferences, useTranslation } from './Preferences';
import {
  Fragment,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import type { Library, Song, Tag } from '../../shared/types.js';
import { api, exportLibrary } from './api';
import { Player, type PlayerHandle } from './Player';
import { Modal } from './Modal';
import { SongEditor, TagEditor } from './Editors';
import { ImportSongs } from './ImportSongs';
import { TrackCover } from './CoverImage';
import { Settings } from './Settings';
import { SongSelection } from './SongSelection';
import { isPhone } from './host';
import { sortSongs, type SongSort, type SortDirection } from './song-order';
import { tagConnections } from './tag-connections';

type Editor = { kind: 'song' | 'tag' | 'manual'; id?: number };
const emptyLibrary: Library = { songs: [], tags: [], edges: [] };
const portrait = window.matchMedia('(orientation: portrait)');
const subscribeToOrientation = (listener: () => void) => {
  portrait.addEventListener('change', listener);
  return () => portrait.removeEventListener('change', listener);
};
const usesCompactLayout = () => isPhone || portrait.matches;

export function App() {
  const { t } = useTranslation();
  const { preferences } = usePreferences();
  const compactLayout = useSyncExternalStore(
    subscribeToOrientation,
    usesCompactLayout,
  );
  const [library, setLibrary] = useState<Library>(emptyLibrary);
  const [songs, setSongs] = useState<Song[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [tagSearch, setTagSearch] = useState('');
  const [songSearch, setSongSearch] = useState('');
  const [sortBy, setSortBy] = useState<SongSort>('title');
  const [sortDirection, setSortDirection] = useState<SortDirection>('asc');
  const [selectedSongs, setSelectedSongs] = useState<number[]>([]);
  const [editor, setEditor] = useState<Editor>();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [libraryVersion, setLibraryVersion] = useState(0);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const player = useRef<PlayerHandle>(null);
  const importFile = useRef<HTMLInputElement>(null);
  const [transferring, setTransferring] = useState(false);
  const tag = library.tags.find((item) => item.id === selected);
  const refresh = () => setRevision((value) => value + 1);
  const importLibrary = async (file: File) => {
    setTransferring(true);
    try {
      if (file.size > 8 * 1024 * 1024)
        throw new Error('A library file must be at most 8 MiB.');
      const result = await api<{ imported: number; existing: number }>(
        '/library/import',
        'POST',
        JSON.parse(await file.text()),
      );
      refresh();
      setNotice(
        `Library imported: ${result.imported} new songs; ${result.existing} existing songs preserved.`,
      );
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Could not import this library.',
      );
    } finally {
      setTransferring(false);
    }
  };

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    void api<Library>('/library')
      .then(async (library) => {
        if (cancelled) return;
        const hasSelectedTag =
          selected !== null && library.tags.some((tag) => tag.id === selected);
        const songs = hasSelectedTag
          ? await api<Song[]>(`/songs?tagId=${selected}`)
          : library.songs;
        if (cancelled) return;
        if (selected !== null && !hasSelectedTag) {
          setSelected(null);
          setSongSearch('');
          setSelectedSongs([]);
        }
        setEditor((current) =>
          current?.kind === 'tag' &&
          current.id !== undefined &&
          !library.tags.some((tag) => tag.id === current.id)
            ? undefined
            : current,
        );
        setLibrary(library);
        setSongs(songs);
        const songIds = new Set(songs.map((song) => song.id));
        setSelectedSongs((ids) => ids.filter((id) => songIds.has(id)));
        setError('');
        setLoading(false);
      })
      .catch((error: Error) => {
        if (!cancelled) {
          setError(error.message);
          setLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [revision, selected]);

  const chooseTag = (id: number | null) => {
    setSelected(id);
    setSongSearch('');
    setSelectedSongs([]);
  };
  const filteredTags = useMemo(() => {
    const query = tagSearch.toLowerCase();
    return library.tags.filter(
      (tag) =>
        (tag.pinned ||
          tag.album ||
          !tag.artist ||
          tag.songCount >= preferences.minimumArtistSongs) &&
        tag.name.toLowerCase().includes(query),
    );
  }, [library.tags, tagSearch, preferences.minimumArtistSongs]);
  const tagGroups = useMemo(
    () => [
      { label: 'PINNED TAGS', tags: filteredTags.filter((tag) => tag.pinned) },
      {
        label: 'CREATED TAGS',
        tags: filteredTags.filter(
          (tag) => !tag.pinned && !tag.artist && !tag.album,
        ),
      },
      {
        label: 'ARTISTS',
        tags: filteredTags.filter(
          (tag) => !tag.pinned && tag.artist && !tag.album,
        ),
      },
      {
        label: 'ALBUMS',
        tags: filteredTags.filter((tag) => !tag.pinned && tag.album),
      },
    ],
    [filteredTags],
  );
  const orderedSongs = useMemo(
    () => sortSongs(songs, sortBy, sortDirection, preferences.language),
    [songs, sortBy, sortDirection, preferences.language],
  );
  const dateFormat = useMemo(
    () =>
      new Intl.DateTimeFormat(preferences.language, { dateStyle: 'medium' }),
    [preferences.language],
  );
  const visibleSongs = useMemo(() => {
    const query = songSearch.toLowerCase();
    return orderedSongs.filter((song) =>
      `${song.title} ${song.artists.join(' ')}`.toLowerCase().includes(query),
    );
  }, [orderedSongs, songSearch]);
  const selectedSongIds = new Set(selectedSongs);
  const toggleSong = (id: number) =>
    setSelectedSongs((ids) =>
      ids.includes(id) ? ids.filter((item) => item !== id) : [...ids, id],
    );
  const { parents, children } = useMemo(
    () => tagConnections(library, selected),
    [library, selected],
  );
  const pin = async () => {
    if (!tag) return;
    try {
      await api(`/tags/${tag.id}`, 'PATCH', { pinned: !tag.pinned });
      refresh();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not pin tag.');
    }
  };
  const tagList = (tags: Tag[]) =>
    tags.map((item) => (
      <button
        key={item.id}
        className={`nav-item ${selected === item.id ? 'selected' : ''}`}
        onClick={() => chooseTag(item.id)}
        title={t(
          '{0} · {1}',
          item.name,
          item.songCount >= 2 ? t('automatic playlist') : t('tag'),
        )}
      >
        <span className="nav-symbol">{item.pinned ? '↗' : '#'}</span>
        <span className="nav-name">{item.name}</span>
        <span className="nav-count">{item.songCount}</span>
      </button>
    ));

  const brand = (
    <a
      className="brand"
      href="/"
      aria-label={t('TagSet home')}
      onClick={(event) => {
        event.preventDefault();
        chooseTag(null);
        window.scrollTo(0, 0);
      }}
    >
      <img className="brand-mark" src="icon.png" alt="" />
      {t('TagSet')}
      <span className="brand-period">.</span>
    </a>
  );

  return (
    <div className={`app-shell${compactLayout ? ' phone-layout' : ''}`}>
      {compactLayout && <header className="compact-brand">{brand}</header>}
      <aside className="sidebar" aria-label={t('Library navigation')}>
        {!compactLayout && brand}
        <div className="library-heading">
          <span className="eyebrow">{t('YOUR LIBRARY')}</span>
          <button
            className="icon-button"
            aria-label={t('Create tag')}
            onClick={() => setEditor({ kind: 'tag' })}
          >
            +
          </button>
        </div>
        <button
          className={`nav-item all-songs ${selected === null ? 'selected' : ''}`}
          onClick={() => chooseTag(null)}
        >
          <span className="nav-symbol">▤</span>
          <span className="nav-name">{t('All songs')}</span>
          <span className="nav-count">{library.songs.length}</span>
        </button>
        <label className="tag-search">
          <span aria-hidden="true">⌕</span>
          <input
            aria-label={t('Find a tag')}
            placeholder={t('Find a tag')}
            value={tagSearch}
            onChange={(event) => setTagSearch(event.target.value)}
          />
          {tagSearch && (
            <button
              className="search-clear"
              type="button"
              aria-label={t('Clear search')}
              onClick={() => setTagSearch('')}
            >
              ×
            </button>
          )}
        </label>
        <nav className="tag-navigation" aria-label={t('Tags')}>
          {tagGroups
            .filter((group) => group.tags.length)
            .map((group) => (
              <Fragment key={t(group.label)}>
                <div className="nav-group-title">
                  {t(group.label)} <span>{group.tags.length}</span>
                </div>
                {tagList(group.tags)}
              </Fragment>
            ))}
          {!filteredTags.length && (
            <p className="sidebar-hint">
              {tagSearch
                ? t('No matching tags.')
                : library.tags.length
                  ? t('No tags meet the visibility settings.')
                  : t(
                      'Your artists, genres, and little obsessions will live here.',
                    )}
            </p>
          )}
        </nav>
        <button className="new-tag" onClick={() => setEditor({ kind: 'tag' })}>
          <span>+</span>
          {t(' New tag')}
        </button>
        <button
          className="text-button settings-button"
          onClick={() => setSettingsOpen(true)}
        >
          {t('Settings')}
        </button>
      </aside>

      <main className="main-panel">
        {notice && (
          <div className="notice" role="status">
            {t(notice)}{' '}
            <button className="text-button" onClick={() => setNotice('')}>
              {t('Dismiss')}
            </button>
          </div>
        )}
        <header className="topbar">
          <div className="breadcrumb">
            {t('Library ')}
            <span>/</span> <strong>{tag?.name ?? t('All songs')}</strong>
          </div>
          <div className="library-transfer">
            <input
              ref={importFile}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) void importLibrary(file);
              }}
            />
            <button
              className="text-button"
              disabled={transferring}
              onClick={() => importFile.current?.click()}
            >
              {t('Import library')}
            </button>
            <button
              className="text-button"
              disabled={transferring}
              onClick={() => {
                setTransferring(true);
                void exportLibrary()
                  .catch((error) =>
                    setError(
                      error instanceof Error
                        ? error.message
                        : 'Could not export the library.',
                    ),
                  )
                  .finally(() => setTransferring(false));
              }}
            >
              {t('Export library')}
            </button>
          </div>
          <button
            className="primary add-song"
            onClick={() => setEditor({ kind: 'song' })}
          >
            <span>+</span>
            {t(' Add song')}
          </button>
        </header>
        <section className="collection-header">
          <div className="collection-intro">
            <span className="eyebrow">
              {selected === null
                ? t('THE WHOLE COLLECTION')
                : (tag?.songCount ?? 0) >= 2
                  ? t('AUTOMATIC PLAYLIST')
                  : t('TAG COLLECTION')}
            </span>
            <h1>{tag?.name ?? t('All songs')}</h1>
            <p>
              {selected === null
                ? t('Every song, a new connection.')
                : t('A collection that grows with your connections.')}
            </p>
            <div className="collection-meta">
              <span>
                {songs.length} {songs.length === 1 ? t('song') : t('songs')}
              </span>
              <span>·</span>
              <span>
                {selected === null
                  ? t('{0} tags to explore', library.tags.length)
                  : t(
                      '{0} child {1}',
                      children.length,
                      children.length === 1 ? t('tag') : t('tags'),
                    )}
              </span>
            </div>
          </div>
        </section>
        <div className="collection-actions">
          <button
            className="primary play-collection"
            disabled={!songs.length || loading}
            onClick={() =>
              player.current?.start(orderedSongs, { shuffle: false })
            }
          >
            ▶ <span>{t('Play collection')}</span>
          </button>
          <button
            className="play-collection"
            disabled={!songs.length || loading}
            onClick={() =>
              player.current?.start(orderedSongs, { shuffle: true })
            }
          >
            ⤨ <span>{t('Shuffle play')}</span>
          </button>
          {tag && (
            <>
              <button onClick={() => void pin()} aria-pressed={tag.pinned}>
                {tag.pinned ? t('↗ Pinned') : t('↗ Pin tag')}
              </button>
              <button onClick={() => setEditor({ kind: 'tag', id: tag.id })}>
                {t('Edit tag')}
              </button>
            </>
          )}
        </div>
        {tag && (parents.length > 0 || children.length > 0) && (
          <div className="collection-connections">
            {parents.length > 0 && (
              <div>
                <span>{t('ALSO PART OF')}</span>
                {parents.map((item) => (
                  <button
                    className="chip"
                    key={item.id}
                    onClick={() => chooseTag(item.id)}
                  >
                    # {item.name}
                  </button>
                ))}
              </div>
            )}
            {children.length > 0 && (
              <div>
                <span>{t('INCLUDES')}</span>
                {children.map((item) => (
                  <button
                    className="chip"
                    key={item.id}
                    onClick={() => chooseTag(item.id)}
                  >
                    # {item.name}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        <div className="songs-toolbar">
          <h2>
            {selected === null ? t('Your songs') : t('Songs in this tag')}
          </h2>
          <div className="song-sort">
            <label>
              {t('Sort by')}
              <select
                value={sortBy}
                onChange={(event) => setSortBy(event.target.value as SongSort)}
              >
                <option value="addedAt">{t('Date added')}</option>
                <option value="title">{t('Song title')}</option>
                <option value="artist">{t('Artist')}</option>
                <option value="album">{t('Album')}</option>
              </select>
            </label>
            <select
              aria-label={t('Sort direction')}
              value={sortDirection}
              onChange={(event) =>
                setSortDirection(event.target.value as SortDirection)
              }
            >
              <option value="asc">
                {sortBy === 'addedAt' ? t('Oldest first') : t('A to Z')}
              </option>
              <option value="desc">
                {sortBy === 'addedAt' ? t('Newest first') : t('Z to A')}
              </option>
            </select>
          </div>
          <div className="song-search-wrap">
            <input
              className="song-search"
              aria-label={t('Search songs')}
              placeholder={t('Search this collection…')}
              value={songSearch}
              onChange={(event) => {
                setSongSearch(event.target.value);
                setSelectedSongs([]);
              }}
            />
            {songSearch && (
              <button
                className="search-clear"
                type="button"
                aria-label={t('Clear search')}
                onClick={() => {
                  setSongSearch('');
                  setSelectedSongs([]);
                }}
              >
                ×
              </button>
            )}
          </div>
        </div>
        {selectedSongs.length > 0 && (
          <SongSelection
            songIds={selectedSongs}
            library={library}
            tag={tag}
            onClear={() => setSelectedSongs([])}
            onChanged={refresh}
            onDeleted={(ids) => ids.forEach((id) => player.current?.remove(id))}
          />
        )}
        {error && (
          <div className="notice error" role="alert">
            {t(error)} <button onClick={refresh}>{t('Try again')}</button>
          </div>
        )}
        {loading ? (
          <div role="status" className="empty-state">
            <span className="empty-symbol">◎</span>
            <h2>{t('Opening your collection…')}</h2>
          </div>
        ) : visibleSongs.length > 0 ? (
          <div className="song-table" role="table" aria-label={t('Songs')}>
            <div className="song-table-head" role="row">
              <span role="columnheader">
                <input
                  type="checkbox"
                  aria-label={t('Select all visible songs')}
                  checked={visibleSongs.every((song) =>
                    selectedSongIds.has(song.id),
                  )}
                  ref={(input) => {
                    if (input)
                      input.indeterminate =
                        selectedSongs.length > 0 &&
                        !visibleSongs.every((song) =>
                          selectedSongIds.has(song.id),
                        );
                  }}
                  onChange={(event) =>
                    setSelectedSongs(
                      event.target.checked
                        ? visibleSongs.map((song) => song.id)
                        : [],
                    )
                  }
                />
              </span>
              <span role="columnheader">#</span>
              <span role="columnheader">{t('TITLE / ARTIST')}</span>
              <span role="columnheader" className="source-label">
                {t('SOURCE')}
              </span>
              <span role="columnheader" className="sr-only">
                {t('Actions')}
              </span>
            </div>
            {visibleSongs.map((song, index) => (
              <div
                className={`song-row${selectedSongIds.has(song.id) ? ' song-selected' : ''}`}
                role="row"
                key={song.id}
              >
                <div role="cell">
                  <input
                    type="checkbox"
                    aria-label={t('Select {0}', song.title)}
                    checked={selectedSongIds.has(song.id)}
                    onChange={() => toggleSong(song.id)}
                  />
                </div>
                <div role="cell">
                  <button
                    className="row-play"
                    aria-label={t('Play {0}', song.title)}
                    onClick={() => player.current?.start([song])}
                  >
                    <span className="row-index">
                      {String(index + 1).padStart(2, '0')}
                    </span>
                    <span className="row-play-icon">▶</span>
                  </button>
                </div>
                <div role="cell" className="song-title-cell track-info">
                  <TrackCover videoId={song.videoId} />
                  <div className="track-details">
                    <button
                      className="song-name"
                      onClick={() => setEditor({ kind: 'song', id: song.id })}
                    >
                      {song.title}
                    </button>
                    <span className="song-artists">
                      {song.artists.join(' · ')}
                    </span>
                    {sortBy === 'album' && (
                      <span className="song-artists">
                        {song.album ?? t('Unknown album')}
                      </span>
                    )}
                    {sortBy === 'addedAt' && (
                      <span className="song-artists">
                        {song.addedAt === undefined
                          ? t('Unknown date')
                          : dateFormat.format(song.addedAt)}
                      </span>
                    )}
                  </div>
                </div>
                <span role="cell" className="source-label">
                  <i />
                  {t(' YouTube')}
                </span>
                <div role="cell">
                  <button
                    className="icon-button"
                    aria-label={t('Edit {0}', song.title)}
                    onClick={() => setEditor({ kind: 'song', id: song.id })}
                  >
                    ···
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className="empty-state">
            <span className="empty-symbol">{songSearch ? '⌕' : '♫'}</span>
            <h2>
              {songSearch
                ? t('Nothing here by that name.')
                : selected === null
                  ? t('Good music finds a home here.')
                  : t('Make the first connection.')}
            </h2>
            <p>
              {songSearch
                ? t('Try another song title or artist.')
                : selected === null
                  ? t(
                      'Add a song, give it a tag, and start connecting your music.',
                    )
                  : t(
                      'Add this tag to a song, or connect a child tag to include its music.',
                    )}
            </p>
            {!songSearch && (
              <button
                onClick={() =>
                  setEditor({
                    kind: selected === null ? 'song' : 'tag',
                    id: selected ?? undefined,
                  })
                }
              >
                {selected === null
                  ? t('+ Add your first song')
                  : t('Connect this tag →')}
              </button>
            )}
          </div>
        )}
        <footer className="library-footer">
          <span className="mini-mark">◎</span>
          {t(' Less sorting. More listening.')}
        </footer>
      </main>

      <Player
        ref={player}
        compactLayout={compactLayout}
        onManageSong={(id) => setEditor({ kind: 'song', id })}
      />
      {settingsOpen && (
        <Modal title={t('Settings')} onClose={() => setSettingsOpen(false)}>
          <Settings
            onImported={refresh}
            libraryVersion={libraryVersion}
            onLibraryChanged={() => {
              player.current?.start([]);
              chooseTag(null);
              refresh();
              setLibraryVersion((value) => value + 1);
            }}
          />
        </Modal>
      )}
      {editor && (
        <Modal
          stickyHeader={editor.kind === 'song'}
          title={
            editor.kind === 'song' || editor.kind === 'manual'
              ? editor.id === undefined
                ? t('Add a song')
                : t('Song details')
              : editor.id === undefined
                ? t('Create a tag')
                : t('Tag connections')
          }
          onClose={() => setEditor(undefined)}
        >
          {editor.kind === 'song' && editor.id === undefined ? (
            <ImportSongs
              library={library}
              onAdded={refresh}
              onImported={(id) => {
                refresh();
                setEditor({ kind: 'song', id });
              }}
              onManual={() => setEditor({ kind: 'manual' })}
              onPlaylistImported={(result) => {
                refresh();
                chooseTag(result.tagId);
                setEditor(undefined);
                setNotice(
                  `Playlist imported: ${result.imported} new songs, ${result.existing} existing songs, ${result.skipped} unavailable entries skipped.`,
                );
              }}
            />
          ) : editor.kind === 'song' || editor.kind === 'manual' ? (
            <SongEditor
              key={`song-${editor.id ?? 'new'}`}
              id={editor.id}
              library={library}
              onChange={refresh}
              onCreated={(id) => setEditor({ kind: 'song', id })}
              onOpenTag={(id) => setEditor({ kind: 'tag', id })}
              onDeleted={(id) => {
                player.current?.remove(id);
                setEditor(undefined);
                refresh();
              }}
            />
          ) : editor.id !== undefined &&
            !library.tags.some((tag) => tag.id === editor.id) ? (
            <p className="muted">{t('Loading tag…')}</p>
          ) : (
            <TagEditor
              key={`tag-${editor.id ?? 'new'}`}
              tag={library.tags.find((tag) => tag.id === editor.id)}
              library={library}
              onChange={refresh}
              onCreated={(id) => setEditor({ kind: 'tag', id })}
              onOpenTag={(id) => setEditor({ kind: 'tag', id })}
              onDeleted={() => {
                if (selected === editor.id) setSelected(null);
                setEditor(undefined);
                refresh();
              }}
            />
          )}
        </Modal>
      )}
    </div>
  );
}
