/** The docs site's Troubleshooting page: an entry for each message that links to it. */
export const TROUBLESHOOTING_URL = 'https://push-based.github.io/vite-plugin-ngp/troubleshooting/';

/**
 * The line a message ends with to send the reader to its entry on Troubleshooting. Pass the
 * anchor as a string literal: `pnpm docs:check` finds every call and fails when the page has no
 * heading with that id (`### Message {#anchor}`).
 */
export function seeTroubleshooting(anchor: string): string {
  return `\nSee ${TROUBLESHOOTING_URL}#${anchor}`;
}
