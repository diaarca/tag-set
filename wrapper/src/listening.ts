import type { Song } from '../../shared/types.js';
import { nativeAudio, request, type PlaybackMessage } from './host.js';
import { ListeningHistory } from './listening-history.js';

let history: ListeningHistory | undefined;
let dirty = false;
let lastWrite = Date.now();
let writing: Promise<void> | undefined;
let suspended = false;

async function storedHistory() {
  const value = await request('readListeningHistory');
  if (value !== null && typeof value !== 'string')
    throw new Error('Listening history could not be read.');
  return value;
}

function saveHistory() {
  if (writing) return writing;
  writing = (async () => {
    const previous = await storedHistory();
    if (!history) history = new ListeningHistory(previous);
    else history.merge(previous);
    if (!dirty) return;
    const data = history.serialize();
    dirty = false;
    try {
      await request('writeListeningHistory', { data, previous });
      lastWrite = Date.now();
    } catch (error) {
      dirty = true;
      throw error;
    }
  })().finally(() => {
    writing = undefined;
  });
  return writing;
}

export function stopListeningSample() {
  if (history?.stop())
    void saveHistory().catch(() => {
      // Keep unsaved listening time for the next checkpoint or recap.
    });
}

export function sampleListening(song: Song, playback: PlaybackMessage) {
  if (suspended) return;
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
    void saveHistory().catch(() => {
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
    void saveHistory().catch(() => {
      // Retry at the next checkpoint.
    });
}

export async function readListeningHistory() {
  if (nativeAudio) return storedHistory();
  do {
    await saveHistory();
  } while (dirty);
  return history!.serialize();
}

export async function mergeListeningHistory(raw: string) {
  // Validate before changing either the recorder or its persisted data.
  new ListeningHistory(raw);
  if (nativeAudio) {
    await request('mergeListeningHistory', raw);
    return;
  }
  await saveHistory();
  history!.merge(raw);
  dirty = true;
  await saveHistory();
}

export async function changeListeningLocation<T>(change: () => Promise<T>) {
  suspended = true;
  history?.stop();
  try {
    await readListeningHistory();
    const result = await change();
    history = undefined;
    dirty = false;
    return result;
  } finally {
    suspended = false;
  }
}

window.addEventListener('pagehide', stopListeningSample);
