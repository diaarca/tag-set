import { useEffect, useRef, useState } from 'react';
import { refreshLibraryFromYouTube } from './api';
import type { LibraryRefreshResult } from './library-api';
import { useTranslation } from './Preferences';

export function LibraryRefresh({ onUpdated }: { onUpdated(): void }) {
  const { t } = useTranslation();
  const controller = useRef<AbortController>(null);
  const [progress, setProgress] = useState<{
    completed: number;
    total: number;
  }>();
  const [cancelling, setCancelling] = useState(false);
  const [result, setResult] = useState<LibraryRefreshResult>();
  const [error, setError] = useState('');
  useEffect(() => () => controller.current?.abort(), []);

  const refresh = async () => {
    if (controller.current) return;
    const scan = new AbortController();
    controller.current = scan;
    setProgress({ completed: 0, total: 0 });
    setResult(undefined);
    setError('');
    try {
      const report = await refreshLibraryFromYouTube(
        scan.signal,
        (completed, total) => setProgress({ completed, total }),
      );
      if (report.albumsAdded) onUpdated();
      if (!scan.signal.aborted) setResult(report);
    } catch (error) {
      if (!scan.signal.aborted)
        setError(
          error instanceof Error
            ? error.message
            : 'The library refresh failed.',
        );
    } finally {
      controller.current = null;
      setProgress(undefined);
      setCancelling(false);
    }
  };
  return (
    <section className="editor-section">
      <h3>{t('YouTube Music library check')}</h3>
      <p className="field-note">
        {t(
          'Check every saved song for availability and fill in missing album names. Results use the public YouTube Music catalog. Playback access can vary by account and region.',
        )}
      </p>
      <div className="button-row">
        <button
          type="button"
          disabled={!!progress}
          onClick={() => void refresh()}
        >
          {t('Refresh from YouTube Music')}
        </button>
        {progress && (
          <button
            type="button"
            disabled={
              cancelling ||
              (progress.total > 0 && progress.completed === progress.total)
            }
            onClick={() => {
              controller.current?.abort();
              setCancelling(true);
            }}
          >
            {t('Cancel')}
          </button>
        )}
      </div>
      {progress && (
        <p className="field-note" role="status">
          {cancelling
            ? t('Cancelling refresh…')
            : progress.total
              ? t(
                  '{0} of {1} songs checked',
                  progress.completed,
                  progress.total,
                )
              : t('Starting library refresh…')}
        </p>
      )}
      {error && (
        <p className="notice error" role="alert">
          {t(error)}
        </p>
      )}
      {result && (
        <div className="notice">
          <div role="status">
            <p>
              {result.total === 0
                ? t('The library has no songs to check.')
                : t(
                    'Songs checked: {0}. Album names added: {1}.',
                    result.total,
                    result.albumsAdded,
                  )}
            </p>
            {result.total > 0 && (
              <p>
                {result.unavailable.length
                  ? t('Unavailable songs: {0}', result.unavailable.length)
                  : t('YouTube Music reported no unavailable songs.')}
              </p>
            )}
            {result.unverified > 0 && (
              <p>
                {t(
                  'Availability could not be verified for {0} songs.',
                  result.unverified,
                )}
              </p>
            )}
            {result.albumErrors > 0 && (
              <p>
                {t('Album lookups failed for {0} songs.', result.albumErrors)}
              </p>
            )}
          </div>
          {result.unavailable.length > 0 && (
            <ul className="unavailable-songs">
              {result.unavailable.map(({ song, reason }) => (
                <li key={song.id}>
                  <strong>{song.title}</strong> · {song.artists.join(', ')}
                  <br />
                  {reason}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}
