import type { Song } from '../../shared/types.js';
import { nativeAudio, request, type PlaybackMessage } from './host.js';
import { ListeningHistory } from './listening-history.js';

let opening: Promise<ListeningHistory> | undefined;
let history: ListeningHistory | undefined;
let saved: string | null;
let dirty = false;
let lastWrite = Date.now();
let writing: Promise<void> | undefined;

function openHistory() {
  return (opening ??= request('readListeningHistory').then((value) => {
    if (value !== null && typeof value !== 'string')
      throw new Error('Listening history could not be read.');
    saved = value;
    history = new ListeningHistory(value);
    return history;
  }));
}

function saveHistory() {
  if (writing || !dirty || !history) return writing;
  const data = history.serialize();
  dirty = false;
  lastWrite = Date.now();
  writing = request('writeListeningHistory', { data, previous: saved })
    .then(
      () => {
        saved = data;
      },
      (error) => {
        dirty = true;
        throw error;
      },
    )
    .finally(() => {
      writing = undefined;
    });
  return writing;
}

export function stopListeningSample() {
  if (history?.stop())
    void saveHistory()?.catch(() => {
      // Keep unsaved listening time for the next checkpoint or recap.
    });
}

export function sampleListening(song: Song, playback: PlaybackMessage) {
  if (
    playback.advertisement ||
    playback.paused ||
    playback.duration <= 0 ||
    playback.videoId !== song.videoId
  ) {
    stopListeningSample();
    return;
  }
  if (!history) {
    void openHistory().catch(() => {
      // Settings surfaces read failures without interrupting playback.
    });
    return;
  }
  if (
    history.observe(
      song,
      playback.loadToken ?? '',
      playback.position,
      Date.now(),
    )
  )
    dirty = true;
  if (Date.now() - lastWrite >= 30_000)
    void saveHistory()?.catch(() => {
      // Retry at the next checkpoint.
    });
}

export async function readListeningHistory() {
  if (nativeAudio) {
    const raw = await request('readListeningHistory');
    if (raw === null || typeof raw === 'string') return raw;
    throw new Error('Listening history could not be read.');
  }
  const history = await openHistory();
  await saveHistory();
  return history.serialize();
}

window.addEventListener('pagehide', stopListeningSample);
