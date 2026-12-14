// Serve the exact built bytes to Playwright, without opening sockets. Retain
// the app's SRI checks for the local copies of the public CDN dependencies.
import fs from 'node:fs';
import path from 'node:path';
const fixtures = {
  '/npm/ethers@6.13.5/dist/ethers.umd.min.js': 'ethers-browser-fixture/dist/ethers.umd.min.js',
  '/npm/qrcodejs@1.0.0/qrcode.min.js': 'qrcodejs/qrcode.min.js',
  '/npm/dompurify@3.2.4/dist/purify.min.js': 'dompurify/dist/purify.min.js',
  '/npm/@tabler/icons-webfont@2.44.0/tabler-icons.min.css': '@tabler/icons-webfont/tabler-icons.min.css',
  '/npm/@tabler/icons-webfont@2.44.0/fonts/tabler-icons.woff2': '@tabler/icons-webfont/fonts/tabler-icons.woff2',
};

export function serveOffline(route, root = path.resolve('public'), missing = [], scripts = []) {
  const request = route.request();
  const {origin,pathname} = new URL(request.url());
  if (origin === 'https://cdn.jsdelivr.net' && fixtures[pathname])
    return route.fulfill({path:'node_modules/'+fixtures[pathname], headers:{'Access-Control-Allow-Origin':'*'}});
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
