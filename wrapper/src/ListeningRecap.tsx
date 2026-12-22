import { useState } from 'react';
import { usePreferences, useTranslation } from './Preferences';
import { listeningDate, listeningRecap } from './listening-history.js';
import { readListeningHistory } from './listening.js';

type Recap = ReturnType<typeof listeningRecap>;

export function ListeningRecap() {
  const { t } = useTranslation();
  const {
    preferences: { language },
  } = usePreferences();
  const today = listeningDate(new Date());
  const year = today.slice(0, 4);
  const [start, setStart] = useState(`${year}-01-01`);
  const [end, setEnd] = useState(today);
  const [recap, setRecap] = useState<Recap>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const show = async () => {
    setBusy(true);
    setRecap(undefined);
    setError(false);
    try {
      setRecap(listeningRecap(await readListeningHistory(), start, end));
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  };
  const duration = (milliseconds: number) => {
    const seconds = Math.max(1, Math.round(milliseconds / 1000));
    const minutes = Math.floor(seconds / 60);
    const unit = (value: number, unit: 'hour' | 'minute' | 'second') =>
      new Intl.NumberFormat(language, {
        style: 'unit',
        unit,
        unitDisplay: 'short',
      }).format(value);
    if (!minutes) return unit(seconds, 'second');
    const hours = Math.floor(minutes / 60);
    if (!hours) return unit(minutes, 'minute');
    return [
      unit(hours, 'hour'),
      ...(minutes % 60 ? [unit(minutes % 60, 'minute')] : []),
    ].join(' ');
  };
  const rankings = recap && [
    {
      title: 'Top songs',
      rows: recap.songs.map((song) => ({
        id: song.videoId,
        name: song.title,
        subtitle: song.artists.join(' · '),
        time: song.time,
      })),
    },
    ...(
      [
        ['Top artists', recap.artists],
        ['Top albums', recap.albums],
      ] as const
    ).map(([title, entries]) => ({
      title,
      rows: entries.map(([name, time]) => ({
        id: name,
        name,
        subtitle: '',
        time,
      })),
    })),
  ];
  return (
    <details className="editor-section listening-recap">
      <summary>{t('Listening recap')}</summary>
      <p className="field-note">
        {t('Based on listening history in the selected library folder.')}
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void show();
        }}
      >
        <fieldset disabled={busy}>
          <div className="recap-dates">
            <label>
              {t('From')}
              <input
                type="date"
                required
                value={start}
                max={end || today}
                onChange={(event) => {
                  setStart(event.target.value);
                  setRecap(undefined);
                }}
              />
            </label>
            <label>
              {t('To')}
              <input
                type="date"
                required
                value={end}
                min={start}
                max={today}
                onChange={(event) => {
                  setEnd(event.target.value);
                  setRecap(undefined);
                }}
              />
            </label>
          </div>
          <button type="submit">
            {busy ? t('Working…') : t('Show recap')}
          </button>
        </fieldset>
      </form>
      {error && (
        <p className="notice error" role="alert">
          {t('Listening history could not be read or saved.')}
        </p>
      )}
      {recap &&
        (recap.time === 0 ? (
          <p className="notice" role="status">
            {t('No listening recorded for these dates.')}
          </p>
        ) : (
          <>
            <div className="recap-totals" role="status">
              <div>
                <strong>{duration(recap.time)}</strong>
                <span>{t('Time listened')}</span>
              </div>
              <div>
                <strong>{recap.songCount.toLocaleString(language)}</strong>
                <span>{t('Songs played')}</span>
              </div>
              <div>
                <strong>{recap.artistCount.toLocaleString(language)}</strong>
                <span>{t('Artists heard')}</span>
              </div>
            </div>
            {rankings
              ?.filter(({ rows }) => rows.length)
              .map(({ title, rows }) => (
                <section className="recap-ranking" key={title}>
                  <h3>{t(title)}</h3>
                  <ol>
                    {rows.map((row) => (
                      <li key={row.id}>
                        <div className="recap-track">
                          <strong>{row.name}</strong>
                          {row.subtitle && <span>{row.subtitle}</span>}
                        </div>
                        <span>{duration(row.time)}</span>
                      </li>
                    ))}
                  </ol>
                </section>
              ))}
          </>
        ))}
    </details>
  );
}
