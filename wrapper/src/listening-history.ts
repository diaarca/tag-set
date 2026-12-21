import type { Song } from '../../shared/types.js';

type Track = Pick<Song, 'videoId' | 'title' | 'artists' | 'album'>;
type Days = Record<string, Record<string, number>>;
type HistoryData = {
  version: 1;
  tracks: Record<string, Track>;
  days: Days;
  sources?: Record<string, Days>;
};
type Sample = { videoId: string; token: string; position: number; at: number };

export function listeningDate(date: Date) {
  return [
    String(date.getFullYear()).padStart(4, '0'),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

const dictionary = <T>(value?: Record<string, T>): Record<string, T> =>
  Object.assign(Object.create(null), value);

function readHistory(raw: string | null): HistoryData {
  const invalid = () => new Error('Listening history could not be read.');
  if (raw === null)
    return { version: 1, tracks: dictionary(), days: dictionary() };
  let data: HistoryData;
  try {
    data = JSON.parse(raw);
  } catch {
    throw invalid();
  }
  const isDictionary = (value: unknown) =>
    value !== null && typeof value === 'object' && !Array.isArray(value);
  if (
    data?.version !== 1 ||
    !isDictionary(data.tracks) ||
    !isDictionary(data.days)
  )
    throw invalid();
  const tracks = dictionary(data.tracks);
  for (const [id, track] of Object.entries(tracks)) {
    if (
      !/^[\w-]{11}$/.test(id) ||
      track?.videoId !== id ||
      typeof track.title !== 'string' ||
      !Array.isArray(track.artists) ||
      !track.artists.every((artist) => typeof artist === 'string') ||
      (track.album !== undefined && typeof track.album !== 'string')
    )
      throw invalid();
  }
  const readDays = (value: Days): Days => {
    if (!isDictionary(value)) throw invalid();
    const days = dictionary(value);
    for (const [date, counts] of Object.entries(days)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !isDictionary(counts))
        throw invalid();
      for (const [id, time] of Object.entries(counts))
        if (!tracks[id] || !Number.isSafeInteger(time) || time <= 0)
          throw invalid();
      days[date] = dictionary(counts);
    }
    return days;
  };
  const days = readDays(data.days);
  if (data.sources !== undefined) {
    if (!isDictionary(data.sources)) throw invalid();
    const sources = dictionary<Days>();
    for (const [source, counts] of Object.entries(data.sources)) {
      if (!/^[\w-]{1,100}$/.test(source)) throw invalid();
      sources[source] = readDays(counts);
    }
    if (
      JSON.stringify(sortedDays(sumSources(sources))) !==
      JSON.stringify(sortedDays(days))
    )
      throw invalid();
    return { version: 1, tracks, days, sources };
  }
  const sources = dictionary({ legacy: days });
  return { version: 1, tracks, days: sumSources(sources), sources };
}

function sortedDays(days: Days) {
  return Object.fromEntries(
    Object.entries(days)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, counts]) => [
        day,
        Object.fromEntries(
          Object.entries(counts).sort(([a], [b]) => a.localeCompare(b)),
        ),
      ]),
  );
}

function sumSources(sources: Record<string, Days>): Days {
  const days = dictionary<Record<string, number>>();
  for (const source of Object.values(sources))
    for (const [day, counts] of Object.entries(source)) {
      const target = (days[day] ??= dictionary());
      for (const [id, time] of Object.entries(counts)) {
        target[id] = (target[id] ?? 0) + time;
        if (!Number.isSafeInteger(target[id]))
          throw new Error('Listening history is too large.');
      }
    }
  return days;
}

export class ListeningHistory {
  private data: HistoryData;
  private previous?: Sample;
  constructor(
    raw: string | null,
    private source = `${Date.now()}-${Math.random().toString(36).slice(2)}`,
  ) {
    this.data = readHistory(raw);
  }
  stop() {
    const active = this.previous !== undefined;
    this.previous = undefined;
    return active;
  }
  observe(track: Track, token: string, position: number, at: number) {
    if (!Number.isFinite(position) || position < 0 || !Number.isFinite(at)) {
      this.stop();
      return false;
    }
    const { videoId, title, artists, album } = track;
    const previous = this.previous;
    this.previous = { videoId, token, position, at };
    if (!previous || previous.videoId !== videoId || previous.token !== token)
      return false;
    const elapsed = at - previous.at;
    const progress = Math.round((position - previous.position) * 1000);
    // Discard seeks and gaps where continuous playback cannot be inferred.
    if (
      elapsed <= 0 ||
      elapsed > 10_000 ||
      progress <= 0 ||
      progress > elapsed + 500
    )
      return false;
    const listened = Math.min(progress, elapsed);
    const end = new Date(at - 1);
    const midnight = new Date(end).setHours(0, 0, 0, 0);
    const beforeMidnight = Math.max(0, midnight - (at - listened));
    this.data.tracks[videoId] = {
      videoId,
      title,
      artists,
      ...(album && { album }),
    };
    if (beforeMidnight)
      this.add(listeningDate(new Date(midnight - 1)), videoId, beforeMidnight);
    this.add(listeningDate(end), videoId, listened - beforeMidnight);
    return true;
  }
  // Each recording source has monotonic counters, so shared snapshots merge once.
  merge(raw: string | null) {
    const incoming = readHistory(raw);
    const sources = dictionary(this.data.sources);
    for (const [source, days] of Object.entries(incoming.sources ?? {})) {
      const target = (sources[source] = dictionary(sources[source]));
      for (const [day, counts] of Object.entries(days)) {
        const totals = (target[day] = dictionary(target[day]));
        for (const [id, time] of Object.entries(counts))
          totals[id] = Math.max(totals[id] ?? 0, time);
      }
    }
    this.data = {
      version: 1,
      tracks: dictionary({ ...incoming.tracks, ...this.data.tracks }),
      days: sumSources(sources),
      sources,
    };
  }
  serialize() {
    return JSON.stringify(this.data);
  }
  private add(day: string, videoId: string, time: number) {
    if (!time) return;
    const sources = (this.data.sources ??= dictionary());
    const source = (sources[this.source] ??= dictionary());
    const counts = (source[day] ??= dictionary());
    counts[videoId] = (counts[videoId] ?? 0) + time;
    const totals = (this.data.days[day] ??= dictionary());
    totals[videoId] = (totals[videoId] ?? 0) + time;
  }
}

export function listeningRecap(raw: string | null, start: string, end: string) {
  const { tracks, days } = readHistory(raw);
  const totals = new Map<string, number>();
  const artists = new Map<string, number>();
  const albums = new Map<string, number>();
  const add = (group: Map<string, number>, key: string, time: number) =>
    group.set(key, (group.get(key) ?? 0) + time);
  for (const [day, counts] of Object.entries(days)) {
    if (day < start || day > end) continue;
    for (const [id, time] of Object.entries(counts)) add(totals, id, time);
  }
  let time = 0;
  for (const [id, listened] of totals) {
    time += listened;
    const track = tracks[id];
    for (const artist of new Set(track.artists)) add(artists, artist, listened);
    if (track.album) add(albums, track.album, listened);
  }
  const top = (group: Map<string, number>) =>
    [...group]
      .sort(
        ([nameA, timeA], [nameB, timeB]) =>
          timeB - timeA || nameA.localeCompare(nameB),
      )
      .slice(0, 5);
  return {
    time,
    songCount: totals.size,
    artistCount: artists.size,
    songs: top(totals).map(([id, time]) => ({ ...tracks[id], time })),
    artists: top(artists),
    albums: top(albums),
  };
}
