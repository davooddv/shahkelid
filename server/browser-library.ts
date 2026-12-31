// The browser library takes seconds to load and most sessions never open a browser, so it loads on first use.
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
export const chromium = () => (require('playwright-core') as typeof import('playwright-core')).chromium;
