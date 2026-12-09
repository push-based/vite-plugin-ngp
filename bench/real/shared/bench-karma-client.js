// Loaded in Karma's page only while bench-specs.mjs makes the spec list (BENCH_KARMA_JSON set),
// never in a timed run. Jasmine doesn't know which file a spec came from, and Karma stops the
// whole run at the first error thrown outside a spec. So this:
// - adds the spec file to every top-level describe's name, `<name> [file:<path>]`, from the
//   call's stack: webpack's eval source maps and esbuild's per-spec chunks both name it there;
// - records an error thrown between specs, with the file of the spec that ran last, instead of
//   letting Karma end the run, and sends both to the bench reporter through __karma__.info.
(function () {
  var depth = 0;
  var lastFile = null;
  var stray = [];
  function fileFromStack() {
    var stack = new Error().stack || '';
    var lines = stack.split('\n');
    // The outermost spec frame: a spec file that calls a shared helper's describe() is the file.
    for (var i = lines.length - 1; i >= 0; i--) {
      var m = lines[i].match(/(src\/[^\s:()?]+\.spec\.ts)/) || lines[i].match(/\/(spec-[^\s:()/?]+)\.js/);
      if (m && lines[i].indexOf('bench-karma-client') < 0) return m[1];
    }
    return 'unknown';
  }
  function wrapDescribe(original) {
    if (!original || original.__bench) return original;
    var wrapped = function (name, body) {
      if (depth > 0) return original.apply(this, arguments);
      var file = fileFromStack();
      depth++;
      try {
        return original.call(this, name + ' [file:' + file + ']', function () {
          depth++;
          try {
            return body.apply(this, arguments);
          } finally {
            depth--;
          }
        });
      } finally {
        depth--;
      }
    };
    wrapped.__bench = true;
    return wrapped;
  }
  ['describe', 'fdescribe', 'xdescribe'].forEach(function (key) {
    var current = wrapDescribe(window[key]);
    Object.defineProperty(window, key, {
      configurable: true,
      get: function () {
        return current;
      },
      set: function (v) {
        current = wrapDescribe(v);
      },
    });
  });
  function install() {
    if (!window.jasmine || !window.jasmine.getEnv) return setTimeout(install, 0);
    window.jasmine.getEnv().addReporter({
      specStarted: function (r) {
        var m = r.fullName.match(/\[file:([^\]]+)\]/);
        lastFile = m ? m[1] : lastFile;
      },
      jasmineDone: function () {
        window.__karma__.info({benchStray: stray});
      },
    });
  }
  install();
  window.addEventListener(
    'error',
    function (event) {
      stray.push({file: lastFile, message: String((event.error && event.error.stack) || event.message).slice(0, 1500)});
      event.preventDefault();
      event.stopImmediatePropagation();
    },
    true,
  );
  var karmaOnError = window.onerror;
  window.onerror = function (message, source, line, col, error) {
    stray.push({file: lastFile, message: String((error && error.stack) || message).slice(0, 1500)});
    return true;
  };
  void karmaOnError;
})();
