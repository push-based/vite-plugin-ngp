// Which components have an update the page hasn't got, asked once for a page.
//
// Angular's HMR code ends every component with a call that imports the component's update module as
// soon as the component loads, for the CLI's dev server, which doesn't compile a component again
// after an edit to its template. This plugin does, so a component arrives with the edit in it, and
// the answer is an empty module. A page of 65 components sent 65 requests for nothing on every
// load, among them the reload that shows a class edit.
//
// One case needs the call: a template saved after the browser fetched its component and before the
// component listens for updates, which on a first load can be seconds. So the call stays, behind a
// question the page's own list answers. The client below runs before every component that imports
// it, and asks the server for the updates it holds. The server sends each as the event an edit
// sends, so a component that's there by then hears it, and one that isn't finds it on the list.

export const UPDATES_CLIENT = '/@ng/pending-updates';
export const RESOLVED_UPDATES_CLIENT = '\0ngp:pending-updates';
export const UPDATE_EVENT = 'angular:component-update';
/** What the page sends to get the updates the server holds. */
export const PENDING_EVENT = 'ngp:pending-updates';

const LOAD_AT_ONCE = /&& (\S+_HmrLoad\(Date\.now\(\)\))/g;

/** Has each component in ngp's code load its update at once only if there is one. Every line stays where it was. */
export function loadPendingUpdates(code: string): string {
  const changed = code.replace(LOAD_AT_ONCE, '&& ɵngpPending.has(id) && $1');
  return changed === code ? code : `${changed}\nimport {pending as ɵngpPending} from ${JSON.stringify(UPDATES_CLIENT)};\n`;
}

export const UPDATES_CLIENT_CODE = `
export const pending = new Set();
if (import.meta.hot) {
  import.meta.hot.on(${JSON.stringify(UPDATE_EVENT)}, ({id}) => pending.add(id));
  import.meta.hot.send(${JSON.stringify(PENDING_EVENT)});
}
`;
