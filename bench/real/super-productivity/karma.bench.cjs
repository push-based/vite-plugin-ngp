// Super Productivity's src/karma.conf.js as `npm run test:once` runs it (its own ChromeHeadless
// launcher already passes --no-sandbox), plus the bench's reporter from ../shared/bench-karma.cjs.
const own = require('./src/karma.conf.js');
const bench = require('./bench-karma.cjs');

module.exports = (config) => {
  own(config);
  bench(config);
};
