// DSpace's karma.conf.js as `npm test` runs it, plus what ../shared/bench-karma.cjs adds: a
// headless Chrome with --no-sandbox in place of its headed Chrome, and the bench's reporter.
const own = require('./karma.conf.js');
const bench = require('./bench-karma.cjs');

module.exports = (config) => {
  own(config);
  bench(config, {headless: true});
};
