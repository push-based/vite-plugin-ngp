#!/usr/bin/env node
// create-ngp, unscoped: what `npm create ngp` and `vp create ngp` run. Both expand `ngp` to this
// package. It runs @push-based/create-ngp, which it depends on at exactly its own version, with the
// same arguments, so there is one scaffolder and the two names write the same app.
import '@push-based/create-ngp/index.js';
