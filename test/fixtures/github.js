/** @file Loopback GitHub endpoints for repository search, manifests and status checks. */
/** @import { TestContext } from 'node:test' */

import { once } from 'node:events';
import { createServer } from 'node:http';
import { request } from '@octokit/request';

/**
 * Serve the selected repositories to a real Octokit client. Strings in the
 * manifest map are sent as raw file contents to test invalid JSON.
 *
 * @param {TestContext} t - Test that owns the server.
 * @param {Record<string, (string | object)[] | number>} pages - Search hits or HTTP error codes by query prefix.
 * @param {Record<string, object | string | number>} manifests - Files or HTTP errors keyed by repository and optional relative path.
 * @param {Record<string, string | number>} [readmes] - README documents or HTTP status codes.
 * @returns {Promise<{github: typeof request, calls: URL[]}>} Client and live request log.
 */
export async function repositories(t, pages, manifests = {}, readmes = {}) {
  const calls = [];
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://localhost');
    calls.push(url);
    res.setHeader('content-type', 'application/json');
    if (url.pathname === '/search/repositories') {
      const query = url.searchParams.get('q');
      const key = Object.keys(pages).find(prefix => query.startsWith(prefix + ' '));
      const page = pages[key] ?? [];
      if (typeof page === 'number') return res.writeHead(page).end('{"message":"private failure"}');
      const items = page.map(item => typeof item === 'string' ? { full_name: item } : item);
      return res.end(JSON.stringify({ items, incomplete_results: false }));
    }

    const [, , owner, repo, path] = url.pathname.split('/');
    const slug = owner + '/' + repo;
    if (path === 'git') {
      const tree = Object.keys(manifests).filter(key => key.startsWith(slug + '/'))
        .map(key => ({ type: 'blob', path: key.slice(slug.length + 1) }));
      return res.end(JSON.stringify({ tree }));
    }
    if (path === 'contents' || path === 'readme') {
      const file = decodeURIComponent(url.pathname.split('/').slice(5).join('/'));
      const key = file && file !== 'package.json' ? slug + '/' + file : slug;
      const pkg = (path === 'readme' ? readmes : manifests)[key] ?? 404;
      if (typeof pkg === 'number') return res.writeHead(pkg).end('{}');
      const text = typeof pkg === 'string' ? pkg : JSON.stringify(pkg);
      return res.end(JSON.stringify({ type: 'file', encoding: 'base64', content: Buffer.from(text).toString('base64') }));
    }
    res.end(JSON.stringify({ full_name: slug, archived: repo === 'archived', disabled: repo === 'disabled' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const github = request.defaults({ baseUrl: 'http://127.0.0.1:' + server.address().port });
  return { github, calls };
}
