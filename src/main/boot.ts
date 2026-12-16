// Entry point of the main process. Turns on Node's on-disk V8 compile cache before
// the (large) main bundle is required, so from the second launch on main.js is not
// parsed and compiled from scratch. The cache lives in the system temp folder: losing
// it only costs one slower launch, and portable builds leave nothing in %APPDATA%.
import { app } from 'electron';
import { join } from 'node:path';
import * as nodeModule from 'node:module';

try {
  const enable = (nodeModule as { enableCompileCache?: (dir?: string) => unknown }).enableCompileCache;
  enable?.(join(app.getPath('temp'), 'chord-compile-cache'));
} catch {
  // an older runtime, or a read-only temp folder: start without the cache
}

// a computed path, so esbuild leaves the main bundle as a separate file
require(join(__dirname, 'main.js'));
