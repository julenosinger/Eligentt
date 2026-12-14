// Only the built tree can supply runtime dependencies. A CDN fallback here
// would hide a missing file from the offline browser checks.
import fs from 'node:fs';
import path from 'node:path';
export function serveOffline(route, root = path.resolve('public'), missing = [], scripts = []) {
  const request = route.request();
  const {origin,pathname} = new URL(request.url());
  if (origin !== 'http://localhost' || pathname.startsWith('/api/') || request.method() !== 'GET') {
    if (['script','stylesheet'].includes(request.resourceType()))
      return route.fulfill({status:204,headers:{'Access-Control-Allow-Origin':'*'}});
    return route.fulfill({json:{error:'offline fixture'},status:503});
  }
  const file = path.join(root, pathname === '/' ? 'index.html' : decodeURIComponent(pathname));
  if (!file.startsWith(root + path.sep) || !fs.existsSync(file) || !fs.statSync(file).isFile()) {
    missing.push(pathname);
    return route.fulfill({status:404});
  }
  if (pathname.endsWith('.js')) scripts.push(pathname);
  return route.fulfill({path:file});
}
