'use strict';

// Apply before bundling so the embedded loader and the lazy copy agree.
module.exports = function loaderTransform(source) {
  const marker = '    if (loaded[path]) return Promise.resolve();';
  if (source.split(marker).length !== 2 || source.includes('window.__ELLIGENTT_BUNDLE')) {
    throw new Error('Unexpected ModuleLoader signature');
  }
  const eol = source.includes('\r\n') ? '\r\n' : '\n';
  return source.replace('function isLoaded(path) { return !!loaded[path]; }',
    "function isLoaded(path) { path = path.replace(/^\\//, ''); var b = window.__ELLIGENTT_BUNDLE; return !!loaded[path] || !!(b && b.files.includes('/' + path)); }"
  ).replace(marker, [
    "    path = path.replace(/^\\//, '');",
    marker,
    '    var bundle = window.__ELLIGENTT_BUNDLE;',
    "    if (bundle && bundle.files.indexOf('/' + path) !== -1) {",
    '      loaded[path] = true;',
    '      return Promise.resolve();',
    '    }',
  ].join(eol));
};
