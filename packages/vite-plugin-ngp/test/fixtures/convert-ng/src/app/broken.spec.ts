// The old target's `exclude` keeps this one out.
it('is excluded', () => {
  throw new Error('broken.spec.ts ran');
});
