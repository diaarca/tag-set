import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createGitHubClient } from '../wrapper/desktop/github.mjs';

const config = { repository: 'example/library', branch: 'main' };
const library = { version: 1, songs: [], tags: [], edges: [], assignments: [] };
const history = { version: 1, tracks: {}, days: {} };
const snapshot = JSON.stringify({ ...library, listeningHistory: history });
const revision = (digit) => digit.repeat(40);

function fixture(files = {}) {
  let head = revision('a'),
    tree,
    commit;
  const requests = [];
  const client = createGitHubClient(
    async () => 'unit-test',
    async (url, options) => {
      assert.equal(new URL(url).origin, 'https://api.github.com');
      assert.equal(options.redirect, 'error');
      const path = new URL(url).pathname.replace('/repos/example/library', '');
      const body = options.body ? JSON.parse(options.body) : undefined;
      requests.push({ path, body });
      if (path === '/git/ref/heads/main')
        return Response.json({ object: { sha: head } });
      if (path.startsWith('/contents/')) {
        assert.equal(new URL(url).searchParams.get('ref'), revision('a'));
        const content = files[path.slice('/contents/'.length)];
        return content === undefined
          ? new Response(null, { status: 404 })
          : Response.json({
              type: 'file',
              size: Buffer.byteLength(content),
              sha: revision('b'),
              encoding: 'base64',
              content: Buffer.from(content).toString('base64'),
            });
      }
      if (path === `/git/commits/${revision('a')}`)
        return Response.json({ tree: { sha: revision('b') } });
      if (path === '/git/trees') {
        tree = body;
        return Response.json({ sha: revision('c') });
      }
      if (path === '/git/commits') {
        commit = body;
        return Response.json({ sha: revision('d') });
      }
      if (path === '/git/refs/heads/main') {
        assert.equal(options.method, 'PATCH');
        assert.equal(body.force, false);
        if (head !== commit.parents[0])
          return new Response(null, { status: 422 });
        for (const entry of tree.tree) files[entry.path] = entry.content;
        head = body.sha;
        return Response.json({ object: { sha: head } });
      }
      throw new Error(`Unexpected request: ${path}`);
    },
  );
  return {
    client,
    files,
    requests,
    advance: () => {
      head = revision('e');
    },
  };
}

test('GitHub pushes two separate files together and preserves other repository files', async () => {
  const f = fixture({ 'notes.txt': 'Keep me' });
  const remote = await f.client.pull(config);
  assert.deepEqual(remote, { data: null, sha: revision('a') });
  assert.deepEqual(await f.client.push(config, snapshot, remote.sha), {
    sha: revision('d'),
  });
  assert.deepEqual(JSON.parse(f.files['library.json']), library);
  assert.deepEqual(JSON.parse(f.files['listening-history.json']), history);
  assert.equal(f.files['notes.txt'], 'Keep me');
  assert.equal(f.files['tagset-library.json'], undefined);
  const tree = f.requests.find(({ path }) => path === '/git/trees').body;
  assert.equal(tree.base_tree, revision('b'));
  assert.deepEqual(
    tree.tree.map(({ path }) => path),
    ['library.json', 'listening-history.json'],
  );
});

test('GitHub pulls both files from one revision and prefers them over the legacy bundle', async () => {
  const f = fixture({
    'library.json': JSON.stringify(library),
    'listening-history.json': JSON.stringify(history),
    'tagset-library.json': 'invalid old backup',
  });
  assert.deepEqual(
    JSON.parse((await f.client.pull(config)).data),
    JSON.parse(snapshot),
  );
  assert.ok(
    !f.requests.some(({ path }) => path.includes('tagset-library.json')),
  );
});

test('GitHub still reads legacy bundles and libraries without listening history', async () => {
  const legacy = fixture({ 'tagset-library.json': snapshot });
  const remote = await legacy.client.pull(config);
  assert.deepEqual(JSON.parse(remote.data), JSON.parse(snapshot));
  await legacy.client.push(config, snapshot, remote.sha);
  assert.deepEqual(JSON.parse(legacy.files['listening-history.json']), history);
  assert.equal(legacy.files['tagset-library.json'], snapshot);
  const libraryOnly = fixture({ 'library.json': JSON.stringify(library) });
  assert.deepEqual(
    JSON.parse((await libraryOnly.client.pull(config)).data),
    library,
  );
});

test('a stale GitHub revision rejects the entire push without changing either file', async () => {
  const files = {
    'library.json': JSON.stringify(library),
    'listening-history.json': JSON.stringify(history),
  };
  const f = fixture({ ...files });
  const remote = await f.client.pull(config);
  f.advance();
  await assert.rejects(
    f.client.push(config, snapshot, remote.sha),
    /GitHub rejected the update/,
  );
  assert.deepEqual(f.files, files);
  await assert.rejects(f.client.push(config, snapshot, null), /revision/);
  await assert.rejects(
    f.client.push(config, JSON.stringify(library), remote.sha),
    /8 MiB/,
  );
  await assert.rejects(
    f.client.pull({ repository: '../private', branch: 'main' }),
    /repository/,
  );
});

test('GitHub distinguishes an inaccessible branch from missing files and reads large blobs by SHA', async () => {
  const denied = createGitHubClient(
    async () => 'unit-test',
    async () => new Response(null, { status: 404 }),
  );
  await assert.rejects(denied.pull(config), /404/);
  const large = createGitHubClient(
    async () => 'unit-test',
    async (url) => {
      if (url.includes('/git/ref/'))
        return Response.json({ object: { sha: revision('a') } });
      if (url.includes('/git/blobs/'))
        return Response.json({
          encoding: 'base64',
          content: Buffer.from(JSON.stringify(library)).toString('base64'),
        });
      if (!url.includes('/contents/library.json'))
        return new Response(null, { status: 404 });
      return Response.json({
        type: 'file',
        size: 2 * 1024 * 1024,
        sha: revision('b'),
        encoding: 'none',
      });
    },
  );
  assert.deepEqual(JSON.parse((await large.pull(config)).data), library);
});
