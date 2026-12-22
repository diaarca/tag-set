import { app, BrowserWindow, ipcMain } from 'electron';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

app.setPath('userData', resolve('.build/interface-test'));
app.whenReady().then(async () => {
  app.dock?.hide();
  const timeout = setTimeout(() => app.exit(1), 20_000);
  try {
    const songs = [1, 2, 3].map((id) => ({
      id,
      videoId: String(id).padStart(11, '0'),
      title: `Song ${id}`,
      artists: ['Artist'],
      ...(id > 1 && { addedAt: Date.UTC(2026, 0, 4 - id) }),
    }));
    let saved = JSON.stringify({
      version: 1,
      nextSongId: 4,
      nextTagId: 2,
      songs,
      tags: [{ id: 1, name: 'Artist', pinned: false }],
      edges: [],
      assignments: songs.map((song) => ({
        songId: song.id,
        tagId: 1,
        origin: 'artist',
      })),
    });
    let exported,
      playback,
      listeningHistory = null,
      preferences = null;
    let githubHasToken = false;
    let githubSha = 'a'.repeat(40);
    let pushedLibrary;
    let githubRemoteData;
    let libraryPath = 'device';
    let folderChoice = null;
    let pendingFolder = null;
    let originalLibrary;
    let locationChanges = 0;
    const commands = [];
    let sleepDeadline = null;
    const reportSleep = (expired = false) =>
      window.webContents.send('wrapper-message', {
        type: 'sleep-timer',
        expiresAt: sleepDeadline,
        expired,
      });
    const native = { exports: {} };
    runInNewContext(readFileSync('wrapper/bundle/queue.js', 'utf8'), native);
    let nativeQueue = native.exports.emptyQueue;
    const window = new BrowserWindow({
      show: false,
      width: 1420,
      height: 900,
      webPreferences: {
        preload: resolve('wrapper/desktop/preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
      },
    });
    window.webContents.session.webRequest.onBeforeRequest(
      { urls: ['https://*/*', 'http://*/*'] },
      (details, done) => done({ cancel: details.url.startsWith('http:') }),
    );
    ipcMain.handle('wrapper-request', (_event, operation, payload) => {
      if (operation === 'libraryLocation')
        return {
          path: libraryPath,
          isDefault: libraryPath === 'device',
        };
      if (operation === 'chooseLibraryFolder') {
        pendingFolder = folderChoice;
        return folderChoice;
      }
      if (operation === 'defaultLibraryFolder') {
        pendingFolder = {
          token: 'default',
          path: 'device',
          data: originalLibrary,
        };
        return pendingFolder;
      }
      if (operation === 'cancelLibraryLocation') {
        pendingFolder = null;
        return null;
      }
      if (operation === 'activateLibraryLocation') {
        assert.equal(payload.token, pendingFolder.token);
        libraryPath = pendingFolder.path;
        saved = pendingFolder.data ?? payload.data;
        pendingFolder = null;
        locationChanges++;
        return saved;
      }
      if (operation === 'hasGitHubToken') return githubHasToken;
      if (operation === 'saveGitHubToken') {
        githubHasToken = true;
        return null;
      }
      if (operation === 'removeGitHubToken') {
        githubHasToken = false;
        return null;
      }
      if (operation === 'githubPull')
        return {
          data: githubRemoteData === undefined ? saved : githubRemoteData,
          sha: githubSha,
        };
      if (operation === 'githubPush') {
        if (payload.sha !== githubSha)
          throw new Error('GitHub rejected the update.');
        pushedLibrary = JSON.parse(payload.data);
        githubSha = 'c'.repeat(40);
        return { sha: githubSha };
      }
      if (operation === 'readPreferences') return preferences;
      if (operation === 'readListeningHistory') return listeningHistory;
      if (operation === 'writeListeningHistory') {
        assert.equal(payload.previous, listeningHistory);
        listeningHistory = payload.data;
        return null;
      }
      if (operation === 'writePreferences') {
        preferences = payload;
        return null;
      }
      if (operation === 'catalog') {
        const { videoId } = payload.body;
        if (payload.endpoint === 'player')
          return {
            playabilityStatus:
              videoId === songs[2].videoId
                ? { status: 'ERROR', reason: 'Video unavailable' }
                : { status: 'OK' },
          };
        if (payload.endpoint === 'next')
          return {
            playlistPanelVideoRenderer: {
              videoId: songs[0].videoId,
              longBylineText: {
                runs: [
                  {
                    text: 'Catalog album',
                    navigationEndpoint: {
                      browseEndpoint: { browseId: 'MPRE_album' },
                    },
                  },
                ],
              },
            },
          };
        assert.equal(payload.endpoint, 'search');
        const { query } = payload.body;
        const byFields =
          query === 'Catalog song-3 Catalog artist Catalog album';
        assert.ok(byFields || ['Catalog', 'Saved only'].includes(query));
        return Array.from(
          { length: byFields ? 4 : query === 'Catalog' ? 16 : 2 },
          (_, index) => ({
            musicResponsiveListItemRenderer: {
              playlistItemData: {
                videoId: String(index + 10).padStart(11, '0'),
              },
              flexColumns: [
                [{ text: `Catalog song ${index + 1}` }],
                [
                  {
                    text: 'Catalog artist',
                    navigationEndpoint: {
                      browseEndpoint: { browseId: 'UCcatalog' },
                    },
                  },
                  ...(byFields && index >= 2
                    ? [
                        {
                          text: 'Catalog album',
                          navigationEndpoint: {
                            browseEndpoint: { browseId: 'MPRE_album' },
                          },
                        },
                      ]
                    : []),
                ],
              ].map((runs) => ({
                musicResponsiveListItemFlexColumnRenderer: { text: { runs } },
              })),
            },
          }),
        );
      }
      if (operation === 'readLibrary') return saved;
      if (operation === 'writeLibrary') {
        assert.equal(payload.previous, saved);
        saved = payload.data;
        return null;
      }
      if (operation === 'exportLibrary') {
        exported = JSON.parse(payload);
        return null;
      }
      throw new Error(`Unexpected operation: ${operation}`);
    });
    await window.webContents.session.protocol.handle('https', (request) => {
      const url = new URL(request.url);
      if (
        url.pathname === '/missing' ||
        url.pathname === '/vi/00000000012/hqdefault.jpg'
      )
        return new Response(null, { status: 404 });
      const padded = url.hostname === 'i.ytimg.com';
      return new Response(
        `<svg xmlns="http://www.w3.org/2000/svg" width="${padded ? 480 : 300}" height="${padded ? 360 : 300}"><rect width="100%" height="100%" fill="black"/><rect x="${padded ? 105 : 0}" y="${padded ? 45 : 0}" width="${padded ? 270 : 300}" height="${padded ? 270 : 300}" fill="purple"/></svg>`,
        { headers: { 'Content-Type': 'image/svg+xml' } },
      );
    });
    const report = () => window.webContents.send('wrapper-message', playback);
    const reportNative = () => {
      window.webContents.send('wrapper-message', {
        type: 'native-queue',
        queue: nativeQueue,
      });
      const current = nativeQueue.songs[nativeQueue.index];
      window.webContents.send('wrapper-message', {
        type: 'playback',
        videoId: current?.videoId ?? null,
        loadToken: null,
        paused: !nativeQueue.playing,
        advertisement: false,
        position: 12,
        duration: 255,
        title: current?.title ?? '',
        loading: false,
      });
    };
    ipcMain.on('wrapper-command', (_event, command) => {
      commands.push(command);
      if (command.type === 'sleep-timer') {
        sleepDeadline = command.minutes
          ? Date.now() + command.minutes * 60_000
          : null;
        reportSleep();
      } else if (command.type === 'queue') {
        nativeQueue = native.exports.queueReducer(
          nativeQueue,
          native.exports.validateQueueAction(command.action),
        );
        reportNative();
      } else if (command.type === 'playback-state') {
        reportNative();
        reportSleep();
      } else if (command.type === 'load') {
        playback = {
          type: 'playback',
          loadToken: command.token,
          videoId: command.videoId,
          paused: false,
          advertisement: false,
          position: 10,
          duration: 255,
          title: 'Song',
        };
        setTimeout(report, 10);
      } else if (playback && ['play', 'pause'].includes(command.type)) {
        playback.paused = command.type === 'pause';
        setTimeout(report, 10);
      }
    });
    const evaluate = (script) => window.webContents.executeJavaScript(script);
    const waitFor = async (condition) => {
      const deadline = Date.now() + 4000;
      while (
        !(typeof condition === 'function'
          ? condition()
          : await evaluate(condition))
      ) {
        assert.ok(Date.now() < deadline, `Timed out: ${condition}`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    };
    const typeInto = async (label, value) => {
      await evaluate(`(() => {
        const input = document.querySelector('[aria-label="${label}"]') ??
          Array.from(document.querySelectorAll('dialog label')).find(
            (element) => element.textContent.trim() === ${JSON.stringify(label)},
          )?.control;
        input.focus();
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    };
    const setSleepTimer = async (minutes) => {
      await evaluate(`(() => {
        const select = document.querySelector('.sleep-timer select');
        Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '${minutes}');
        select.dispatchEvent(new Event('change', {bubbles: true}));
      })()`);
      await waitFor(() => sleepDeadline !== null || minutes === 0);
      await waitFor(
        `document.querySelector('.sleep-timer select').value === '${minutes ? 'active' : '0'}'`,
      );
    };
    const press = (key) =>
      evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown', {
      key: ${JSON.stringify(key)}, bubbles: true, cancelable: true,
    }))`);
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    const beforeSelection = saved;
    await evaluate(`document.querySelector('[aria-label="Select Song 1"]').click();
      document.querySelector('[aria-label="Select Song 2"]').click();`);
    await waitFor(
      "document.querySelector('.song-selection strong')?.textContent === '2 selected'",
    );
    assert.equal(
      await evaluate(
        'document.querySelector(\'[aria-label="Select all visible songs"]\').indeterminate',
      ),
      true,
    );
    await evaluate("document.querySelector('.song-selection button').click()");
    await waitFor('!!document.querySelector(\'[aria-label="Tag to assign"]\')');
    await typeInto('Tag to assign', 'Batch');
    await press('Enter');
    await waitFor("!document.querySelector('.song-selection')");
    const batchTag = JSON.parse(saved).tags.find(
      (tag) => tag.name === 'Batch',
    ).id;
    assert.equal(
      JSON.parse(saved).assignments.filter((row) => row.tagId === batchTag)
        .length,
      2,
    );
    await evaluate(
      "Array.from(document.querySelectorAll('.tag-navigation .nav-name')).find(item => item.textContent === 'Batch').closest('button').click()",
    );
    await waitFor("document.querySelectorAll('.song-row').length === 2");
    await evaluate(
      'document.querySelector(\'[aria-label="Select all visible songs"]\').click(); document.querySelector(\'[aria-label="Select all visible songs"]\').focus()',
    );
    await press('Backspace');
    await waitFor(
      "document.querySelector('dialog[open]')?.textContent.includes('Remove “Batch”')",
    );
    await evaluate("document.querySelector('dialog .danger').click()");
    await waitFor(
      "!document.querySelector('.song-row') && !document.querySelector('dialog[open]')",
    );
    assert.equal(JSON.parse(saved).songs.length, 3);
    await evaluate(
      "Array.from(document.querySelectorAll('.tag-navigation .nav-name')).find(item => item.textContent === 'Artist').closest('button').click()",
    );
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    await evaluate(
      'document.querySelector(\'[aria-label="Select Song 1"]\').click(); document.querySelector(\'[aria-label="Select Song 1"]\').focus()',
    );
    await press('Delete');
    await waitFor("!!document.querySelector('dialog .danger')");
    await evaluate("document.querySelector('dialog .danger').click()");
    await waitFor(
      "document.querySelectorAll('.song-row').length === 2 && !document.querySelector('dialog[open]')",
    );
    assert.deepEqual(JSON.parse(saved).songs[0].artists, ['Artist']);
    await evaluate(
      'document.querySelector(\'[aria-label="Select all visible songs"]\').click()',
    );
    await waitFor("!!document.querySelector('.song-selection')");
    await evaluate("document.querySelector('.song-selection button').click()");
    await waitFor('!!document.querySelector(\'[aria-label="Tag to remove"]\')');
    await evaluate(`(() => {
      const select = document.querySelector('[aria-label="Tag to remove"]');
      Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(select, '1');
      select.dispatchEvent(new Event('change', {bubbles: true}));
    })()`);
    await waitFor("!document.querySelector('dialog select + button').disabled");
    await evaluate("document.querySelector('dialog select + button').click()");
    await waitFor(
      "!document.querySelector('.song-row') && !document.querySelector('dialog[open]')",
    );
    assert.equal(
      JSON.parse(saved).assignments.filter(
        (row) => row.tagId === 1 && row.origin === 'excluded',
      ).length,
      3,
    );
    await evaluate("document.querySelector('.all-songs').click()");
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    await evaluate(
      'document.querySelector(\'[aria-label="Select Song 1"]\').click(); document.querySelector(\'[aria-label="Search songs"]\').focus()',
    );
    await press('Backspace');
    assert.equal(
      await evaluate("!!document.querySelector('dialog[open]')"),
      false,
    );
    await evaluate(`(() => {
      const select = document.querySelector('.song-sort label select');
      select.value = 'addedAt';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await waitFor(
      "Array.from(document.querySelectorAll('.song-name'), item => item.textContent).join(',') === 'Song 1,Song 3,Song 2'",
    );
    await evaluate(
      "document.querySelector('.primary.play-collection').click()",
    );
    await waitFor(
      "Array.from(document.querySelectorAll('.queue-list strong'), item => item.textContent).join(',') === 'Song 3,Song 2'",
    );
    await typeInto('Search songs', 'Song 2');
    await waitFor(
      "document.querySelectorAll('.song-row').length === 1 && !document.querySelector('.song-selection')",
    );
    await evaluate(
      'document.querySelector(\'[aria-label="Select all visible songs"]\').click(); document.querySelector(\'[aria-label="Select all visible songs"]\').focus()',
    );
    await press('Delete');
    await waitFor("!!document.querySelector('dialog .danger')");
    assert.equal(JSON.parse(saved).songs.length, 3); // Confirmation precedes deletion.
    await evaluate("document.querySelector('dialog .danger').click()");
    await waitFor(
      "!document.querySelector('dialog[open]') && !document.querySelector('.song-row')",
    );
    assert.deepEqual(
      JSON.parse(saved).songs.map((song) => song.id),
      [1, 3],
    );
    await waitFor(
      "document.querySelectorAll('.queue-list li').length === 1 && document.querySelector('.queue-list strong')?.textContent === 'Song 3'",
    );
    saved = beforeSelection;
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      "!!document.querySelector('dialog input[type=checkbox]:not(:disabled)')",
    );
    await evaluate(
      "document.querySelector('dialog input[type=checkbox]').click()",
    );
    await waitFor(
      "document.querySelector('dialog input[type=checkbox]')?.checked === true",
    );
    assert.equal(JSON.parse(preferences).normalizeVolume, true);
    await waitFor(
      "!document.querySelector('dialog input[type=checkbox]').disabled",
    );
    assert.ok(
      commands.some(
        (command) => command.type === 'normalization' && command.enabled,
      ),
    );
    await evaluate(
      "Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Refresh from YouTube Music').click()",
    );
    await waitFor(
      "document.querySelector('.unavailable-songs li')?.textContent.includes('Song 3')",
    );
    assert.equal(JSON.parse(saved).songs[0].album, 'Catalog album');
    assert.equal(JSON.parse(saved).songs.length, 3);
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    await waitFor(
      "Array.from(document.querySelectorAll('.tag-navigation .nav-name')).some(item => item.textContent === 'Catalog album')",
    );
    await evaluate("document.querySelector('.new-tag').click()");
    await waitFor("!!document.querySelector('dialog[open] input')");
    await evaluate(`const input = document.querySelector('dialog input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Mood');
      input.dispatchEvent(new Event('input', { bubbles: true }));`);
    await new Promise((resolve) => setTimeout(resolve, 25));
    await evaluate("document.querySelector('dialog form button').click()");
    await waitFor(
      "Array.from(document.querySelectorAll('.tag-navigation button')).some(button => button.textContent.includes('Mood'))",
    );
    await waitFor('!!document.querySelector(\'[aria-label="Parent tag"]\')');
    await typeInto('Parent tag', 'Atmosphere');
    await waitFor(
      "document.querySelector('[role=option]')?.textContent.includes('Create “Atmosphere”')",
    );
    await press('Enter');
    await waitFor(
      "document.querySelector('.relationship-list')?.textContent.includes('Atmosphere')",
    );
    await typeInto('Child tag', 'ART');
    await waitFor(
      "document.querySelector('[role=option]')?.textContent.trim() === 'Artist'",
    );
    await evaluate("document.querySelector('[role=option]').click()");
    await waitFor(
      "Array.from(document.querySelectorAll('.relationship-list')).some(list => list.textContent.includes('Artist'))",
    );
    const edges = JSON.parse(saved).edges;
    assert.equal(edges.length, 2);
    await typeInto('Child tag', ' artist ');
    assert.equal(
      await evaluate("document.querySelectorAll('[role=option]').length"),
      0,
    );
    await typeInto('Parent tag', 'ARTIST');
    await press('Enter');
    await waitFor(
      "document.querySelector('[role=alert]')?.textContent.includes('cycle')",
    );
    assert.deepEqual(JSON.parse(saved).edges, edges);
    await typeInto('Parent tag', 'Mood');
    assert.equal(
      await evaluate("document.querySelectorAll('[role=option]').length"),
      0,
    );
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    await evaluate(
      'document.querySelector(\'[aria-label="Edit Song 1"]\').click()',
    );
    await waitFor('!!document.querySelector(\'[aria-label="Tag to assign"]\')');
    await typeInto('Tag to assign', 'Focus');
    await press('Enter');
    await waitFor(
      "document.querySelector('.membership-list')?.textContent.includes('Focus')",
    );
    await typeInto('Tag to assign', ' moo ');
    await waitFor(
      "document.querySelector('[role=option]')?.textContent.trim() === 'Mood'",
    );
    // Navigate to the explicit creation option, then back to the existing tag.
    await press('ArrowDown');
    await waitFor(
      "document.querySelector('[role=option][aria-selected=true]')?.textContent.includes('Create')",
    );
    await press('ArrowUp');
    await waitFor(
      "document.querySelector('[role=option][aria-selected=true]')?.textContent.trim() === 'Mood'",
    );
    await press('Enter');
    await waitFor(
      '!!document.querySelector(\'[aria-label="Remove direct Mood tag"]\')',
    );
    await typeInto('Tag to assign', ' MOOD ');
    assert.equal(
      await evaluate("document.querySelectorAll('[role=option]').length"),
      0,
    );
    const tags = JSON.parse(saved).tags;
    assert.equal(
      tags.filter((tag) => tag.name.toLowerCase() === 'mood').length,
      1,
    );
    assert.ok(tags.some((tag) => tag.name === 'Focus'));
    await press('Escape');
    await waitFor(
      "document.querySelector('[role=combobox]')?.getAttribute('aria-expanded') === 'false'",
    );
    assert.ok(await evaluate("!!document.querySelector('dialog[open]')"));
    const [width, height] = window.getSize();
    window.setSize(width, 500);
    await waitFor('innerHeight <= 500');
    assert.ok(
      await evaluate(`(() => {
        const dialog = document.querySelector('dialog[open]');
        const close = dialog.querySelector('[aria-label="Close dialog"]');
        dialog.scrollTop = dialog.scrollHeight;
        const { x, y, width, height } = close.getBoundingClientRect();
        return dialog.scrollTop > 0 &&
          document.elementFromPoint(x + width / 2, y + height / 2) === close;
      })()`),
      'The close button stays clickable when song details scroll.',
    );
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    await waitFor("!document.querySelector('dialog[open]')");
    window.setSize(width, height);
    await evaluate(
      "Array.from(document.querySelectorAll('.tag-navigation button')).find(button => button.textContent.includes('Mood')).click()",
    );
    await waitFor(
      "!!document.querySelector('.collection-actions button[aria-pressed]')",
    );
    await evaluate(
      "document.querySelector('.collection-actions button[aria-pressed]').click()",
    );
    await waitFor(
      "document.querySelector('.collection-actions button[aria-pressed]')?.getAttribute('aria-pressed') === 'true'",
    );
    assert.ok(JSON.parse(saved).tags.find((tag) => tag.name === 'Mood').pinned);
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor(
      "Array.from(document.querySelectorAll('.tag-navigation button')).some(button => button.textContent.includes('Mood'))",
    );
    const tagNames =
      "Array.from(document.querySelectorAll('.tag-navigation .nav-name'), item => item.textContent)";
    const groupTitles =
      "Array.from(document.querySelectorAll('.nav-group-title'), item => item.firstChild.textContent.trim())";
    assert.deepEqual(await evaluate(tagNames), [
      'Mood',
      'Atmosphere',
      'Focus',
      'Artist',
      'Catalog album',
    ]);
    assert.deepEqual(await evaluate(groupTitles), [
      'PINNED TAGS',
      'CREATED TAGS',
      'ARTISTS',
      'ALBUMS',
    ]);
    await typeInto('Find a tag', 'ART');
    await waitFor(
      "document.querySelectorAll('.tag-navigation button').length === 1",
    );
    assert.deepEqual(await evaluate(groupTitles), ['ARTISTS']);
    assert.deepEqual(await evaluate(tagNames), ['Artist']);
    await typeInto('Find a tag', '');
    await waitFor(
      "document.querySelectorAll('.tag-navigation button').length === 5",
    );
    await evaluate(
      "Array.from(document.querySelectorAll('.tag-navigation .nav-name')).find(item => item.textContent === 'Artist').closest('button').click()",
    );
    await waitFor(
      "document.querySelector('.breadcrumb strong')?.textContent === 'Artist'",
    );
    await evaluate(
      "document.querySelector('.collection-actions button[aria-pressed]').click()",
    );
    await waitFor(
      "document.querySelector('.tag-navigation .nav-name')?.textContent === 'Artist'",
    );
    assert.deepEqual(await evaluate(tagNames), [
      'Artist',
      'Mood',
      'Atmosphere',
      'Focus',
      'Catalog album',
    ]);
    assert.deepEqual(await evaluate(groupTitles), [
      'PINNED TAGS',
      'CREATED TAGS',
      'ALBUMS',
    ]);
    await evaluate(
      "document.querySelector('.collection-actions button[aria-pressed]').click()",
    );
    await waitFor(
      "document.querySelector('.tag-navigation .nav-name')?.textContent === 'Mood'",
    );
    assert.deepEqual(await evaluate(tagNames), [
      'Mood',
      'Atmosphere',
      'Focus',
      'Artist',
      'Catalog album',
    ]);
    await evaluate("document.querySelector('.all-songs').click()");
    await waitFor(
      "document.querySelector('.breadcrumb strong')?.textContent === 'All songs'",
    );
    await evaluate(
      "Math.random = () => 0; Array.from(document.querySelectorAll('.collection-actions button')).find(button => button.textContent.includes('Shuffle play')).click()",
    );
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 2' && !document.querySelector('[aria-label=Seek]').disabled",
    );
    assert.equal(playback.videoId, songs[1].videoId);
    await waitFor(
      "document.querySelector('.wrapper-cover img')?.style.transform.startsWith('scale(1.33333')",
    );
    playback.artwork = 'https://lh3.googleusercontent.com/album';
    report();
    await waitFor(
      "document.querySelector('.wrapper-cover img')?.naturalWidth === 300 && document.querySelector('.wrapper-cover img').style.transform === ''",
    );
    playback.artwork = 'https://lh3.googleusercontent.com/missing';
    report();
    await waitFor(
      "document.querySelector('.wrapper-cover img')?.src.includes('hqdefault.jpg') && document.querySelector('.wrapper-cover img').style.transform.startsWith('scale(1.33333')",
    );
    assert.equal(
      await evaluate(
        "document.querySelector('[aria-label=Shuffle]').getAttribute('aria-pressed')",
      ),
      'true',
    );
    assert.ok(
      await evaluate(
        "document.querySelector('[aria-label=\"Repeat: all\"]').classList.contains('active')",
      ),
    );
    await evaluate(
      "document.querySelector('.primary.play-collection').click()",
    );
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 1'",
    );
    await waitFor(
      "!!document.querySelector('[aria-label=Pause]') && !document.querySelector('[aria-label=Seek]').disabled",
    );
    assert.equal(
      await evaluate(`document.hasFocus = () => true;
      Object.defineProperty(document, 'hidden', { get: () => false });
      const seek = document.querySelector('[aria-label=Seek]'); seek.focus();
      const event = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true });
      seek.dispatchEvent(event); event.defaultPrevented;`),
      true,
    );
    await waitFor("!!document.querySelector('[aria-label=Play]')");
    assert.ok(commands.some((command) => command.type === 'pause'));
    await evaluate(
      "Array.from(document.querySelectorAll('.topbar button')).find(button => button.textContent.includes('Export library')).click()",
    );
    await waitFor(
      "!document.querySelector('.library-transfer button').disabled",
    );
    assert.equal(exported.songs.length, 3);
    assert.ok(exported.tags.find((tag) => tag.name === 'Mood').pinned);
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      '!!document.querySelector(\'[aria-label="GitHub repository"]:not(:disabled)\')',
    );
    await typeInto('GitHub repository', 'example/library');
    await typeInto('GitHub token', 'unit_test');
    await evaluate(
      "Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Save connection').click()",
    );
    await waitFor(
      "!!Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Pull from GitHub' && !button.disabled)",
    );
    await evaluate(
      "Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Pull from GitHub').click()",
    );
    await waitFor(
      "!!Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Push to GitHub' && !button.disabled)",
    );
    githubSha = 'b'.repeat(40);
    await evaluate(
      "Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Push to GitHub').click()",
    );
    await waitFor(
      "document.querySelector('dialog [role=alert]')?.textContent.includes('GitHub rejected')",
    );
    assert.equal(pushedLibrary, undefined);
    const remote = JSON.parse(saved);
    remote.songs.push({
      id: remote.nextSongId++,
      videoId: 'abcdefghijk',
      title: 'Deleted song',
      artists: [],
    });
    remote.tags.push({
      id: remote.nextTagId++,
      name: 'Deleted tag',
      pinned: false,
      artist: false,
    });
    githubRemoteData = JSON.stringify(remote);
    const localBeforePush = saved;
    const githubButton = (label) =>
      `Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === ${JSON.stringify(label)})`;
    const clickGitHub = (label) => evaluate(`${githubButton(label)}.click()`);
    await clickGitHub('Push to GitHub');
    await waitFor(`!!${githubButton('Replace GitHub library')}`);
    await clickGitHub('Cancel');
    assert.equal(pushedLibrary, undefined);
    assert.equal(saved, localBeforePush);
    await clickGitHub('Push to GitHub');
    await waitFor(`!!${githubButton('Replace GitHub library')}`);
    await clickGitHub('Replace GitHub library');
    await waitFor(
      "document.querySelector('dialog [role=status]')?.textContent.includes('pushed')",
    );
    assert.equal(pushedLibrary.songs.length, 3);
    assert.equal(pushedLibrary.listeningHistory.version, 1);
    assert.equal(saved, localBeforePush);
    assert.ok(!pushedLibrary.tags.some((tag) => tag.name === 'Deleted tag'));
    assert.equal(JSON.parse(preferences).githubRepository, 'example/library');
    assert.ok(!preferences.includes('unit_test'));
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      '!!document.querySelector(\'[aria-label="Language"]:not(:disabled)\')',
    );
    await evaluate(`const language = document.querySelector('[aria-label="Language"]');
      language.value = 'fr'; language.dispatchEvent(new Event('change', { bubbles: true }));`);
    await waitFor(
      "document.documentElement.lang === 'fr' && document.querySelector('#modal-title')?.textContent === 'Paramètres'",
    );
    assert.equal(JSON.parse(preferences).language, 'fr');
    assert.ok(
      await evaluate(
        "Array.from(document.querySelectorAll('.song-name')).some(item => item.textContent === 'Song 1')",
      ),
    );
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor(
      "document.documentElement.lang === 'fr' && document.querySelectorAll('.song-row').length === 3",
    );
    assert.equal(
      await evaluate(
        "document.querySelector('.all-songs .nav-name').textContent",
      ),
      'Tous les morceaux',
    );
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      '!!document.querySelector(\'[aria-label="Langue"]:not(:disabled)\')',
    );
    await evaluate(`const languageAgain = document.querySelector('[aria-label="Langue"]');
      languageAgain.value = 'en'; languageAgain.dispatchEvent(new Event('change', { bubbles: true }));`);
    await waitFor("document.documentElement.lang === 'en'");
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    await evaluate(
      "Array.from(document.querySelectorAll('.tag-navigation .nav-name')).find(item => item.textContent === 'Artist').closest('button').click()",
    );
    await waitFor(
      "document.querySelector('.breadcrumb strong')?.textContent === 'Artist'",
    );
    await evaluate(
      "document.querySelector('.collection-actions button[aria-pressed]').click()",
    );
    await waitFor(
      "document.querySelector('.collection-actions button[aria-pressed]')?.getAttribute('aria-pressed') === 'true'",
    );
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      '!!document.querySelector(\'[aria-label="Minimum songs for unpinned artist tags"]:not(:disabled)\')',
    );
    await typeInto('Minimum songs for unpinned artist tags', '4');
    await evaluate(
      "document.querySelector('[name=minimumArtistSongs]').form.requestSubmit()",
    );
    await waitFor(
      "!document.querySelector('[name=minimumArtistSongs]').disabled",
    );
    assert.equal(JSON.parse(preferences).minimumArtistSongs, 4);
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    assert.ok((await evaluate(tagNames)).includes('Artist'));
    await evaluate(
      "document.querySelector('.collection-actions button[aria-pressed]').click()",
    );
    await waitFor(
      "document.querySelectorAll('.tag-navigation .nav-name').length === 4",
    );
    assert.deepEqual(await evaluate(tagNames), [
      'Mood',
      'Atmosphere',
      'Focus',
      'Catalog album',
    ]);
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor(
      "document.querySelectorAll('.song-row').length === 3 && document.querySelectorAll('.tag-navigation .nav-name').length === 4",
    );
    assert.deepEqual(await evaluate(tagNames), [
      'Mood',
      'Atmosphere',
      'Focus',
      'Catalog album',
    ]);
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      '!!document.querySelector(\'[aria-label="Minimum songs for unpinned artist tags"]:not(:disabled)\')',
    );
    await typeInto('Minimum songs for unpinned artist tags', '0');
    await evaluate(
      "document.querySelector('[name=minimumArtistSongs]').form.requestSubmit()",
    );
    await waitFor(
      "document.querySelectorAll('.tag-navigation .nav-name').length === 5",
    );
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    originalLibrary = saved;
    await evaluate("document.querySelector('.row-play').click()");
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 1'",
    );
    await waitFor(
      "document.querySelector('.play-toggle')?.getAttribute('aria-label') === 'Pause'",
    );
    playback.position = 10;
    report();
    await new Promise((resolve) => setTimeout(resolve, 300));
    playback.position = 10.25;
    report();
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor("!!document.querySelector('.listening-recap summary')");
    await evaluate(
      "document.querySelector('.listening-recap summary').click()",
    );
    await evaluate(
      "document.querySelector('.listening-recap form').requestSubmit()",
    );
    await waitFor(
      "document.querySelector('.recap-ranking li')?.textContent.includes('Song 1')",
    );
    assert.ok(JSON.parse(listeningHistory).tracks[songs[0].videoId]);
    const recorded = JSON.parse(listeningHistory);
    const day = Object.keys(recorded.days)[0];
    const timeBeforePull = recorded.days[day][songs[0].videoId];
    githubRemoteData = JSON.stringify({
      ...JSON.parse(saved),
      listeningHistory: {
        version: 1,
        tracks: recorded.tracks,
        days: { [day]: { [songs[0].videoId]: 1000 } },
        sources: { remote: { [day]: { [songs[0].videoId]: 1000 } } },
      },
    });
    await evaluate("document.querySelector('[aria-label=Pause]').click()");
    for (let pull = 0; pull < 2; pull++) {
      await clickGitHub('Pull from GitHub');
      await waitFor(
        "document.querySelector('.notice[role=status]')?.textContent.includes('pulled')",
      );
      assert.equal(
        JSON.parse(listeningHistory).days[day][songs[0].videoId],
        timeBeforePull + 1000,
      );
    }
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    await setSleepTimer(1);
    await setSleepTimer(30);
    await evaluate("document.querySelector('.sleep-timer button').click()");
    await waitFor(() => sleepDeadline === null);
    await setSleepTimer(1);
    sleepDeadline = null;
    reportSleep(true);
    await waitFor(
      "document.querySelector('.play-toggle')?.getAttribute('aria-label') === 'Play' && document.querySelector('.sleep-timer select').value === '0'",
    );
    await evaluate("document.querySelector('.play-toggle').click()");
    await waitFor(
      "document.querySelector('.play-toggle')?.getAttribute('aria-label') === 'Pause'",
    );
    const beforeLocationCommands = commands.length;
    const otherLibrary = JSON.stringify({
      version: 1,
      nextSongId: 101,
      nextTagId: 101,
      songs: [
        {
          id: 100,
          videoId: 'abcdefghijk',
          title: 'Other song',
          artists: ['Other artist'],
        },
      ],
      tags: [{ id: 100, name: 'Other artist', pinned: false, artist: true }],
      edges: [],
      assignments: [{ songId: 100, tagId: 100, origin: 'artist' }],
    });
    folderChoice = {
      token: 'existing',
      path: 'cloud/existing',
      data: otherLibrary,
    };
    await evaluate("document.querySelector('.settings-button').click()");
    const clickLocation = (label) =>
      evaluate(
        `Array.from(document.querySelectorAll('.library-location button')).find(button => button.textContent === ${JSON.stringify(label)}).click()`,
      );
    await waitFor(
      "!!document.querySelector('.library-location button:not(:disabled)')",
    );
    await clickLocation('Choose library folder');
    await waitFor(
      "!!Array.from(document.querySelectorAll('.library-location button')).find(button => button.textContent === 'Replace current library' && !button.disabled)",
    );
    assert.equal(locationChanges, 0);
    assert.equal(saved, originalLibrary);
    await clickLocation('Cancel');
    await waitFor("!document.querySelector('.library-location [role=alert]')");
    assert.equal(locationChanges, 0);
    await clickLocation('Choose library folder');
    await waitFor(
      "!!Array.from(document.querySelectorAll('.library-location button')).find(button => button.textContent === 'Replace current library' && !button.disabled)",
    );
    await clickLocation('Replace current library');
    await waitFor(
      "document.querySelectorAll('.song-row').length === 1 && document.querySelector('.song-name')?.textContent === 'Other song'",
    );
    assert.equal(locationChanges, 1);
    assert.equal(libraryPath, 'cloud/existing');
    assert.equal(
      await evaluate(
        "document.querySelector('.library-location .library-path').textContent",
      ),
      'cloud/existing',
    );
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Choose a song or tag.'",
    );
    assert.ok(
      commands
        .slice(beforeLocationCommands)
        .some((command) => command.type === 'pause'),
    );
    await waitFor(`${githubButton('Push to GitHub')}?.disabled === false`);
    await clickGitHub('Push to GitHub');
    await waitFor(`!!${githubButton('Replace GitHub library')}`);
    await clickGitHub('Cancel');
    const previousRemoteData = githubRemoteData;
    githubRemoteData = null;
    await clickGitHub('Push to GitHub');
    await waitFor(
      "Array.from(document.querySelectorAll('.notice[role=status]')).some(notice => notice.textContent.includes('pushed'))",
    );
    assert.equal(pushedLibrary.songs[0].title, 'Other song');
    assert.equal(pushedLibrary.listeningHistory.version, 1);
    githubRemoteData = previousRemoteData;
    folderChoice = {
      token: 'invalid',
      path: 'cloud/invalid',
      data: '{"version":1}',
    };
    await waitFor(
      "!!document.querySelector('.library-location button:not(:disabled)')",
    );
    await clickLocation('Choose library folder');
    await waitFor(
      "document.querySelector('.library-location [role=alert]')?.textContent.includes('Invalid library')",
    );
    assert.equal(locationChanges, 1);
    folderChoice = {
      token: 'empty',
      path: 'cloud/empty',
      data: null,
    };
    await clickLocation('Choose library folder');
    await waitFor(
      "document.querySelector('.library-location [role=status]')?.textContent.includes('updated')",
    );
    assert.equal(locationChanges, 2);
    assert.equal(JSON.parse(saved).songs[0].title, 'Other song');
    const external = JSON.parse(saved);
    external.songs[0].title = 'External edit';
    saved = JSON.stringify(external);
    await clickLocation('Reload library');
    await waitFor(
      "document.querySelector('.song-name')?.textContent === 'External edit'",
    );
    await clickLocation('Use default folder');
    await waitFor(
      "!!Array.from(document.querySelectorAll('.library-location button')).find(button => button.textContent === 'Replace current library' && !button.disabled)",
    );
    await clickLocation('Replace current library');
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    assert.equal(libraryPath, 'device');
    assert.equal(saved, originalLibrary);
    await evaluate(
      'document.querySelector(\'[aria-label="Close dialog"]\').click()',
    );
    for (const width of [1420, 1000, 390]) {
      window.setSize(width, 900);
      await new Promise((resolve) => setTimeout(resolve, 50));
      if (width === 1000)
        assert.equal(
          await evaluate(
            "getComputedStyle(document.querySelector('.player-panel')).gridColumnStart",
          ),
          '2',
        );
      if (width === 390)
        assert.equal(
          await evaluate(
            "getComputedStyle(document.querySelector('.app-shell')).display",
          ),
          'block',
        );
    }
    const desktopAgent = window.webContents.getUserAgent();
    window.setSize(900, 1100);
    await waitFor(
      "!!document.querySelector('.compact-brand .brand') && !!document.querySelector('.phone-mini-player') && document.querySelector('.player-panel').inert",
    );
    await evaluate(
      "document.querySelector('.primary.play-collection').click()",
    );
    await waitFor(
      "document.querySelector('.mini-player-details strong')?.textContent === 'Song 1' && !!document.querySelector('.phone-mini-player [aria-label=Pause]')",
    );
    await evaluate("document.querySelector('.mini-player-open').click()");
    await waitFor(
      "getComputedStyle(document.querySelector('.main-panel')).visibility === 'hidden' && document.documentElement.style.overflow === 'hidden'",
    );
    window.setSize(1000, 600);
    await waitFor(
      "!document.querySelector('.phone-mini-player') && !document.querySelector('.player-panel').inert && document.documentElement.style.overflow !== 'hidden'",
    );
    assert.equal(
      await evaluate("document.querySelector('.now-playing h2').textContent"),
      'Song 1',
    );
    await evaluate('window.scrollTo(0, 100)');
    assert.ok(await evaluate('window.scrollY > 0'));
    await evaluate("document.querySelector('.sidebar .brand').click()");
    await waitFor('window.scrollY === 0');
    window.setSize(900, 1100);
    await waitFor("!!document.querySelector('.phone-player-open')");
    await press('Escape');
    await waitFor(
      "document.querySelector('.player-panel').inert && document.activeElement.className === 'mini-player-open'",
    );
    for (const agent of [
      'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
      'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/130.0 Mobile Safari/537.36',
    ]) {
      window.webContents.setUserAgent(agent);
      window.setSize(390, 844);
      await window.loadFile(resolve('wrapper/bundle/index.html'));
      await waitFor(
        "!!document.querySelector('.phone-mini-player') && document.querySelectorAll('.song-row').length === 3 && !document.querySelector('.primary.play-collection').disabled",
      );
      assert.equal(
        await evaluate(
          "getComputedStyle(document.querySelector('.player-panel')).display",
        ),
        'none',
      );
      assert.equal(
        await evaluate(
          "document.querySelectorAll('.phone-mini-player .icon-button:disabled').length",
        ),
        3,
      );
      assert.ok(
        await evaluate("document.querySelector('.player-panel').inert"),
      );
      assert.ok(
        await evaluate(
          "Math.abs(document.querySelector('.phone-mini-player').getBoundingClientRect().bottom - innerHeight) < 1",
        ),
      );
      await evaluate(
        'document.querySelector(\'[aria-label="Select all visible songs"]\').click()',
      );
      await waitFor(
        "document.querySelector('.song-selection strong')?.textContent === '3 selected'",
      );
      await evaluate(
        "document.querySelector('.song-selection button').click()",
      );
      await waitFor("!!document.querySelector('dialog[open]')");
      assert.ok(
        await evaluate(
          "document.querySelector('dialog').getBoundingClientRect().right <= innerWidth && document.querySelector('.main-panel').scrollWidth <= document.querySelector('.main-panel').clientWidth",
        ),
      );
      await evaluate(
        'document.querySelector(\'[aria-label="Close dialog"]\').click()',
      );
      await evaluate(
        "Array.from(document.querySelectorAll('.song-selection button')).find(button => button.textContent === 'Clear selection').click()",
      );
      await evaluate(
        "document.querySelector('.primary.play-collection').click()",
      );
      await waitFor(
        "document.querySelector('.mini-player-details strong')?.textContent === 'Song 1' && !!document.querySelector('.phone-mini-player [aria-label=Pause]')",
      );
      await waitFor(
        "document.querySelector('.mini-player-cover img')?.style.transform.startsWith('scale(1.33333')",
      );
      window.setSize(390, 640);
      await waitFor('innerHeight <= 640');
      await evaluate('window.scrollTo(0, 100)');
      const libraryScroll = await evaluate('window.scrollY');
      assert.ok(libraryScroll > 0);
      assert.equal(
        await evaluate(
          "document.querySelector('.compact-brand').getBoundingClientRect().top",
        ),
        0,
      );
      await evaluate("document.querySelector('.mini-player-open').click()");
      await waitFor(
        "document.querySelector('.player-panel').classList.contains('phone-player-open') && getComputedStyle(document.querySelector('.main-panel')).visibility === 'hidden' && getComputedStyle(document.querySelector('.compact-brand')).visibility === 'hidden'",
      );
      assert.equal(
        await evaluate(
          "getComputedStyle(document.querySelector('.phone-mini-player')).position",
        ),
        'fixed',
      );
      await evaluate(
        "document.querySelector('.phone-mini-player [aria-label=Pause]').click()",
      );
      await waitFor(
        "!!document.querySelector('.phone-mini-player [aria-label=Play]')",
      );
      await evaluate(
        "document.querySelector('.phone-mini-player [aria-label=Play]').click()",
      );
      await waitFor(
        "!!document.querySelector('.phone-mini-player [aria-label=Pause]')",
      );
      await evaluate(
        'document.querySelector(\'.phone-mini-player [aria-label="Next song"]\').click()',
      );
      await waitFor(
        "document.querySelector('.now-playing h2')?.textContent === 'Song 2' && document.querySelector('.mini-player-details strong')?.textContent === 'Song 2' && !document.querySelector('[aria-label=Seek]').disabled",
      );
      await evaluate(
        'document.querySelector(\'.phone-mini-player [aria-label="Previous song"]\').click()',
      );
      await waitFor(
        "document.querySelector('.mini-player-details strong')?.textContent === 'Song 1' && !document.querySelector('[aria-label=Seek]').disabled",
      );
      await evaluate(
        "document.querySelector('.phone-player-header button').click()",
      );
      await waitFor(
        "getComputedStyle(document.querySelector('.player-panel')).display === 'none'",
      );
      assert.equal(await evaluate('window.scrollY'), libraryScroll);
      assert.equal(
        await evaluate('document.activeElement.className'),
        'mini-player-open',
      );
      await evaluate("document.querySelector('.compact-brand .brand').click()");
      await waitFor('window.scrollY === 0');
      window.setSize(390, 844);
      await waitFor('innerHeight > 640');
      await evaluate("document.querySelector('.mini-player-open').click()");
      const swipeOn = async (selector, dx, dy, scrolling = false) => {
        await evaluate(`(() => {
          const panel = document.querySelector('.player-panel');
          panel.scrollTop = ${scrolling ? 100 : 0};
          const target = document.querySelector(${JSON.stringify(selector)});
          const start = new Event('touchstart', {bubbles:true});
          Object.defineProperty(start, 'touches', {value:[{clientX:50,clientY:100}]});
          target.dispatchEvent(start);
          panel.scrollTop = 0;
          const end = new Event('touchend', {bubbles:true});
          Object.defineProperty(end, 'changedTouches', {value:[{clientX:50 + ${dx},clientY:100 + ${dy}}]});
          target.dispatchEvent(end);
        })()`);
        await new Promise((resolve) => setTimeout(resolve, 25));
      };
      const expanded =
        "document.querySelector('.player-panel').classList.contains('phone-player-open')";
      await swipeOn('.wrapper-cover', 150, 10);
      assert.ok(await evaluate(expanded));
      await swipeOn('.wrapper-cover', 0, -130);
      assert.ok(await evaluate(expanded));
      await swipeOn('.wrapper-cover', 0, 130, true);
      assert.ok(await evaluate(expanded));
      await swipeOn('[aria-label=Seek]', 0, 130);
      assert.ok(await evaluate(expanded));
      await swipeOn('.wrapper-cover', 0, 130);
      await waitFor(
        "getComputedStyle(document.querySelector('.player-panel')).display === 'none'",
      );
      await evaluate(
        "document.querySelector('.mini-player-open').click(); document.querySelector('.wrapper-site-toggle').click()",
      );
      await waitFor(
        "!!document.querySelector('.wrapper-site-open .wrapper-music-surface:not([hidden])')",
      );
      await new Promise((resolve) => setTimeout(resolve, 100));
      const layout = commands
        .filter((command) => command.type === 'layout')
        .at(-1);
      assert.equal(layout.visible, true);
      assert.ok(
        layout.y + layout.height <=
          (await evaluate(
            "document.querySelector('.phone-mini-player').getBoundingClientRect().top",
          )) +
            1,
      );
      await evaluate(
        "document.querySelector('.phone-player-header button').click()",
      );
      await waitFor("!document.querySelector('.wrapper-site-open')");
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(
        commands.filter((command) => command.type === 'layout').at(-1).visible,
        false,
      );
      window.setSize(844, 390);
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.ok(
        await evaluate(
          "Math.abs(document.querySelector('.phone-mini-player').getBoundingClientRect().bottom - innerHeight) < 1",
        ),
      );
      await evaluate("document.querySelector('.mini-player-open').click()");
      await waitFor(
        "getComputedStyle(document.querySelector('.player-panel')).display === 'block'",
      );
      await evaluate(
        "document.querySelector('.phone-player-header button').click()",
      );
    }
    window.webContents.setUserAgent(
      'Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148',
    );
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    assert.equal(
      await evaluate("!!document.querySelector('.phone-mini-player')"),
      false,
    );
    window.webContents.setUserAgent(desktopAgent);
    window.webContents.debugger.attach('1.3');
    await window.webContents.debugger.sendCommand('Page.enable');
    await window.webContents.debugger.sendCommand(
      'Page.addScriptToEvaluateOnNewDocument',
      {
        source: 'window.tagsetNativeAudio = true;',
      },
    );
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor("document.querySelectorAll('.song-row').length === 3");
    assert.equal(
      await evaluate("!!document.querySelector('.wrapper-site-toggle')"),
      false,
    );
    await evaluate(
      "document.querySelector('.primary.play-collection').click()",
    );
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 1' && !document.querySelector('[aria-label=Seek]').disabled",
    );
    await evaluate("document.querySelector('.play-toggle').click()");
    await waitFor(
      "document.querySelector('.play-toggle')?.getAttribute('aria-label') === 'Play'",
    );
    assert.equal(nativeQueue.playing, false);
    nativeQueue = native.exports.queueReducer(nativeQueue, { type: 'next' });
    reportNative();
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 2' && document.querySelector('.play-toggle')?.getAttribute('aria-label') === 'Pause'",
    );
    await evaluate(
      'document.querySelector(\'.transport [aria-label="Next song"]\').click()',
    );
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 3'",
    );
    assert.equal(nativeQueue.index, 2);
    await evaluate(
      'document.querySelector(\'.transport [aria-label="Repeat: all"]\').click()',
    );
    assert.equal(nativeQueue.repeat, 'one');
    await setSleepTimer(5);
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor(
      "document.querySelector('.now-playing h2')?.textContent === 'Song 3' && document.querySelector('.play-toggle')?.getAttribute('aria-label') === 'Pause'",
    );
    assert.equal(nativeQueue.index, 2);
    assert.equal(nativeQueue.repeat, 'one');
    await waitFor(
      "document.querySelector('.sleep-timer select').value === 'active'",
    );
    await setSleepTimer(0);
    assert.equal(nativeQueue.playing, true);
    await evaluate("document.querySelector('.settings-button').click()");
    await waitFor(
      "!!document.querySelector('dialog input[type=checkbox]:not(:disabled)')",
    );
    const commandCount = commands.length;
    await evaluate(
      "document.querySelector('dialog input[type=checkbox]').click()",
    );
    await waitFor(
      "document.querySelector('dialog input[type=checkbox]')?.checked === false && !document.querySelector('dialog input[type=checkbox]').disabled",
    );
    assert.equal(JSON.parse(preferences).normalizeVolume, false);
    await waitFor(() =>
      commands
        .slice(commandCount)
        .some(
          (command) =>
            command.type === 'normalization' && command.enabled === false,
        ),
    );
    const beforeReset = saved;
    const savedPreferences = preferences;
    const savedToken = githubHasToken;
    const remoteLibrary = JSON.stringify(pushedLibrary);
    const resetClick = (label) =>
      evaluate(
        `Array.from(document.querySelectorAll('.library-reset button')).find(button => button.textContent === ${JSON.stringify(label)}).click()`,
      );
    await resetClick('Reset library');
    await waitFor("!!document.querySelector('.library-reset [role=alert]')");
    assert.equal(saved, beforeReset);
    await resetClick('Cancel');
    await waitFor("!document.querySelector('.library-reset [role=alert]')");
    assert.equal(saved, beforeReset);
    await resetClick('Reset library');
    await waitFor("!!document.querySelector('.library-reset [role=alert]')");
    await resetClick('Delete all songs and tags');
    await waitFor(
      "document.querySelector('.library-reset [role=status]')?.textContent === 'Library reset.'",
    );
    await waitFor(() => nativeQueue.songs.length === 0 && !nativeQueue.playing);
    assert.deepEqual(JSON.parse(saved).songs, []);
    assert.deepEqual(JSON.parse(saved).tags, []);
    assert.equal(preferences, savedPreferences);
    assert.equal(githubHasToken, savedToken);
    assert.equal(JSON.stringify(pushedLibrary), remoteLibrary);
    await window.loadFile(resolve('wrapper/bundle/index.html'));
    await waitFor("!!document.querySelector('.empty-state')");
    assert.equal(
      await evaluate("document.querySelectorAll('.song-row').length"),
      0,
    );
    await evaluate("document.querySelector('.add-song').click()");
    await waitFor("!!document.querySelector('dialog input')");
    const searchCatalog = async (query) => {
      await evaluate(`(() => {
        const input = document.querySelector('dialog input');
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(query)});
        input.dispatchEvent(new Event('input', { bubbles: true }));
      })()`);
      await evaluate("document.querySelector('dialog form').requestSubmit()");
    };
    await searchCatalog('Catalog');
    await waitFor(
      "document.querySelectorAll('.catalog-results li').length === 16",
    );
    await waitFor(
      "document.querySelector('.catalog-results li:first-child .track-cover img')?.naturalWidth > 0 && document.querySelector('.catalog-results li:nth-child(3) .track-cover')?.textContent === '♫'",
    );
    for (const number of [1, 2]) {
      await evaluate(
        `document.querySelector('[aria-label="Import Catalog song ${number}"]').click()`,
      );
      await waitFor(
        `document.querySelector('dialog[open] .catalog-results')?.children.length === ${16 - number}`,
      );
      assert.equal(
        await evaluate("document.querySelector('dialog input').value"),
        'Catalog',
      );
    }
    await evaluate("document.querySelector('dialog').scrollTop = 2000");
    assert.ok(
      await evaluate(`(() => {
        const dialog = document.querySelector('dialog');
        const close = dialog.querySelector('[aria-label="Close dialog"]');
        return dialog.scrollTop > 0 && close.getBoundingClientRect().top >= dialog.getBoundingClientRect().top;
      })()`),
    );
    await evaluate(
      `document.querySelector('[aria-label="Close dialog"]').click()`,
    );
    await waitFor(
      "!document.querySelector('dialog') && document.querySelectorAll('.song-row').length === 2",
    );
    await waitFor(
      'document.querySelector(\'.song-row .track-cover img[src$="/00000000010/hqdefault.jpg"]\')?.naturalWidth > 0',
    );
    assert.deepEqual(
      JSON.parse(saved).songs.map((song) => song.title),
      ['Catalog song 1', 'Catalog song 2'],
    );
    await evaluate("document.querySelector('.add-song').click()");
    await searchCatalog('Catalog');
    await waitFor(
      "document.querySelectorAll('.catalog-results li').length === 14",
    );
    await searchCatalog('Saved only');
    await waitFor(
      "document.querySelector('dialog [role=status]')?.textContent === 'All matching songs are already in your library.'",
    );
    assert.equal(
      await evaluate("document.querySelectorAll('.catalog-results li').length"),
      0,
    );
    await evaluate(
      "Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Search by fields').click()",
    );
    await waitFor(
      "document.querySelectorAll('dialog input').length === 3 && document.querySelector('dialog button[type=submit]').disabled",
    );
    await typeInto('Song title', 'Catalog song-3');
    await typeInto('Artist', 'Catalog artist');
    await typeInto('Album', 'Catalog album');
    await evaluate("document.querySelector('dialog form').requestSubmit()");
    await waitFor(
      "document.querySelectorAll('.catalog-results li').length === 1 && document.querySelector('.catalog-results li strong').textContent === 'Catalog song 3'",
    );
    assert.ok(
      await evaluate(
        "document.querySelector('.catalog-results li').textContent.includes('Catalog album')",
      ),
    );
    await evaluate(
      "Array.from(document.querySelectorAll('dialog button')).find(button => button.textContent === 'Quick search').click()",
    );
    await waitFor(
      "document.querySelectorAll('dialog input').length === 1 && document.querySelector('dialog input').value === 'Saved only'",
    );
    window.webContents.debugger.detach();
    window.destroy();
    clearTimeout(timeout);
    console.log(
      'Passed: bulk selection/tag edits/exclusions/deletion/queue cleanup, searchable tag assignment/creation, cycle rejection, tag grouping/search/pinning, persistence, export, shuffle/repeat, slider keyboard controls, settings persistence, GitHub sharing conflicts, French translation, artist visibility, library folder confirmation/cancellation/reload, library reset confirmation/cancellation/persistence, phone player controls/swipes/orientation, native queue synchronization, responsive layout, and repeated song imports from search.',
    );
    app.quit();
  } catch (error) {
    console.error(error);
    app.exit(1);
  }
});
