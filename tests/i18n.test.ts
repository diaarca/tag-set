import { test } from 'node:test';
import assert from 'node:assert/strict';
import { translate } from '../wrapper/src/i18n';
import '../wrapper/protocol.js';

test('language selection translates labels and notices without translating song metadata', () => {
  assert.equal(translate('en', 'Settings'), 'Settings');
  assert.equal(translate('fr', 'Settings'), 'Paramètres');
  assert.equal(translate('fr', 'Play {0}', 'Settings'), 'Lire Settings');
  assert.equal(
    translate(
      'fr',
      'Library imported: 2 new songs; 3 existing songs preserved.',
    ),
    'Bibliothèque importée : 2 nouveaux morceaux ; 3 morceaux existants conservés.',
  );
  assert.equal(translate('fr', 'An external error'), 'An external error');
  for (let attempt = 0; attempt < 2; attempt++) {
    assert.equal(
      translate(
        'fr',
        'GitHub request failed (403). Check the repository, branch, token, and its Contents permission.',
      ),
      'La requête GitHub a échoué (403). Vérifiez le dépôt, la branche, le jeton et sa permission Contents.',
    );
    assert.equal(
      translate(
        'fr',
        'Playlist imported: 1 new songs, 2 existing songs, 3 unavailable entries skipped.',
      ),
      'Playlist importée : 1 nouveaux morceaux, 2 morceaux existants, 3 entrées indisponibles ignorées.',
    );
  }
  assert.equal(translate('fr', ' Settings '), ' Paramètres ');
  assert.equal(translate('en', 'Play {0}', 'Settings'), 'Play Settings');
  assert.equal(
    globalThis.tagsetProtocol.validatePreferences({
      version: 1,
      normalizeVolume: false,
    }).language,
    'en',
  );
  assert.throws(
    () =>
      globalThis.tagsetProtocol.validatePreferences({
        version: 1,
        normalizeVolume: false,
        language: 'unknown',
      }),
    /language/,
  );
});
