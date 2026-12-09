// `ng serve`'s proxy for the bench: src/proxy.conf.mjs, the app's own, pointed at the bench's
// stand-in for Rails (api-stub.mjs on 3430) instead of Rails on 3000, plus the page itself.
//
// In development OpenProject's pages come from Rails, which links the scripts and stylesheets the
// Angular dev server holds under /assets/frontend. The bench has no Rails, so the page comes
// from the stub, through the dev server, at /bench/: the browser then loads the page and the
// frontend from one origin. /assets/frontend/media, which the app's config also sends to Rails,
// stays with the dev server: Rails would only serve it from an earlier `ng build`.

export default [
  {
    context: ['/api', '/bench'],
    target: 'http://127.0.0.1:3430',
    secure: false,
    timeout: 360000,
  },
];
