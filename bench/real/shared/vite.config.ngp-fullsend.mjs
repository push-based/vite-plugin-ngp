// bench/full-send only: the app's own vite.config.ngp.mjs, compiling with full-send. The plugin
// reads NGP_COMPILER as the default for its `compiler` option on this branch.
process.env.NGP_COMPILER = 'full-send';
export default (await import('./vite.config.ngp.mjs')).default;
