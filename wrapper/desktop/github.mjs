import '../protocol.js';
import { libraryText, maxLibraryBytes } from './storage.mjs';

export function createGitHubClient(readToken, fetcher = fetch) {
  const call = async (path, options = {}, allowMissing = false) => {
    const token = await readToken();
    if (!token) throw new Error('Save a GitHub token first.');
    const response = await fetcher(`https://api.github.com${path}`, {
      ...options,
      redirect: 'error',
      signal: AbortSignal.timeout(30_000),
      headers: {
        Accept: 'application/vnd.github.object+json',
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-GitHub-Api-Version': '2022-11-28',
      },
    });
    if (response.status === 404 && allowMissing) return null;
    if (!response.ok) {
      if ([409, 422].includes(response.status))
        throw new Error(
          'GitHub rejected the update. Check for remote changes or branch permissions before pushing again.',
        );
      throw new Error(
        `GitHub request failed (${response.status}). Check the repository, branch, token, and its Contents permission.`,
      );
    }
    const text = await response.text();
    if (Buffer.byteLength(text) > 12 * 1024 * 1024)
      throw new Error('GitHub response is too large.');
    return JSON.parse(text);
  };
  const config = (value) => {
    const { repository, branch } =
      globalThis.tagsetProtocol.validateGitHubConfig(value);
    return { path: `/repos/${repository}`, branch };
  };
  const validSHA = (value) => {
    if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value))
      throw new Error('Invalid GitHub revision.');
    return value;
  };
  const readFile = async (path, filename, revision) => {
    const file = await call(
      `${path}/contents/${filename}?ref=${revision}`,
      {},
      true,
    );
    if (!file) return null;
    if (
      file.type !== 'file' ||
      typeof file.size !== 'number' ||
      file.size < 0 ||
      file.size > maxLibraryBytes
    )
      throw new Error('Invalid shared library file.');
    const sha = validSHA(file.sha);
    const blob =
      file.encoding === 'base64'
        ? file
        : await call(`${path}/git/blobs/${sha}`);
    if (blob.encoding !== 'base64' || typeof blob.content !== 'string')
      throw new Error('Invalid GitHub library response.');
    return libraryText(
      new TextDecoder('utf-8', { fatal: true }).decode(
        Buffer.from(blob.content, 'base64'),
      ),
    );
  };
  return {
    async pull(value) {
      const { path, branch } = config(value);
      const head = await call(
        `${path}/git/ref/heads/${encodeURIComponent(branch)}`,
      );
      const sha = validSHA(head.object?.sha);
      const library = await readFile(path, 'library.json', sha);
      const history = await readFile(path, 'listening-history.json', sha);
      const legacy =
        library === null
          ? await readFile(path, 'tagset-library.json', sha)
          : null;
      const data = library ?? legacy;
      if (data === null && history === null) return { data: null, sha };
      const combined = JSON.parse(
        data ??
          '{"version":1,"songs":[],"tags":[],"edges":[],"assignments":[]}',
      );
      if (history !== null) combined.listeningHistory = JSON.parse(history);
      return { data: libraryText(JSON.stringify(combined)), sha };
    },
    async push(value, data, sha) {
      const { path, branch } = config(value);
      validSHA(sha);
      const { listeningHistory, ...library } = JSON.parse(libraryText(data));
      const history = libraryText(JSON.stringify(listeningHistory));
      const parent = await call(`${path}/git/commits/${sha}`);
      const tree = await call(`${path}/git/trees`, {
        method: 'POST',
        body: JSON.stringify({
          base_tree: validSHA(parent.tree?.sha),
          tree: [
            {
              path: 'library.json',
              mode: '100644',
              type: 'blob',
              content: JSON.stringify(library),
            },
            {
              path: 'listening-history.json',
              mode: '100644',
              type: 'blob',
              content: history,
            },
          ],
        }),
      });
      const commit = await call(`${path}/git/commits`, {
        method: 'POST',
        body: JSON.stringify({
          message: 'Update TagSet library and listening history',
          tree: validSHA(tree.sha),
          parents: [sha],
        }),
      });
      const revision = validSHA(commit.sha);
      const result = await call(
        `${path}/git/refs/heads/${encodeURIComponent(branch)}`,
        {
          method: 'PATCH',
          body: JSON.stringify({ sha: revision, force: false }),
        },
      );
      if (result.object?.sha !== revision)
        throw new Error(
          'GitHub did not confirm the library update. Check the remote library before trying again.',
        );
      return { sha: revision };
    },
  };
}
