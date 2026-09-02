import { registerRootComponent } from 'expo';

import App from './App';

// Not `expo/AppEntry.js`, which is the usual entry for a template app. That
// shim imports `../../App` relative to its own location inside node_modules,
// and pnpm stores the real copy of `expo` under the root .pnpm directory rather
// than in apps/mobile/node_modules — so those two levels up land in the store,
// not in this app, and the bundle fails to resolve its own root component.
registerRootComponent(App);
