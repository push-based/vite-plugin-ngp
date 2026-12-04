# Security Policy

## Supported versions

Only the latest release of `@push-based/vite-plugin-ngp` and `@push-based/create-ngp` gets fixes. Both are still 0.x, and we don't backport.

## Reporting a vulnerability

Don't open a public issue. Email open-source@push-based.io with what you found, how to reproduce it, and which versions it affects.

The plugin runs at dev and build time, inside Vite. Two kinds of report matter most:

- **The dev server serves something it shouldn't**, such as a file outside the project through the plugin's middleware.
- **The published package runs code it shouldn't**, such as from the ngp build or the native engines it carries.

A vulnerability in Angular, ngp itself or Vite belongs with that project. We'll still want to know if the plugin makes it easier to exploit.
