// Electron Forge config for `pnpm run package`. It builds an unsigned macOS
// .app into out/, with no osxSign, osxNotarize or maker. It adds no updater
// module, so the app never checks for updates (ADR-0002 clause 1).

// `scripts/build.mts` bundles every dependency into dist/, so the .app needs
// only package.json and dist/.
const KEEP = /^\/(?:package\.json$|dist(?:\/|$))/;

/** Forge passes each path relative to the project, with a leading `/`; `''` is the project itself. */
export function ignoreFile(file: string): boolean {
  return file !== '' && !KEEP.test(file);
}

export default {
  packagerConfig: {
    name: 'Repo Dashboard',
    asar: true,
    ignore: ignoreFile,
    // `name` names Repo Dashboard.app; these name the app in the menu bar,
    // Dock and Finder.
    extendInfo: {
      CFBundleName: 'Repo Dashboard',
      CFBundleDisplayName: 'Repo Dashboard',
    },
  },
  makers: [],
};
