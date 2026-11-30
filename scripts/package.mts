// Builds the unsigned macOS .app into out/ with forge.config.ts. It calls
// Forge's API instead of the electron-forge CLI: the CLI refuses pnpm's default
// node_modules layout, which only matters when the app ships node_modules.
// This app ships only the bundled dist/.

import { api } from '@electron-forge/core';

await api.package({ dir: process.cwd(), platform: 'darwin', interactive: true });
