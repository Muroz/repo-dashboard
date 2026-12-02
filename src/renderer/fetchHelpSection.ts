// The build replaces __FETCH_HELP_MARKDOWN__ with the README.md section headed
// "Set up git access before Fetch on refresh",
// so the help needs no network and no hand-written copy (ADR-0038 clause 1).
// See scripts/rendererBuild.mts and vitest.config.mts.
declare const __FETCH_HELP_MARKDOWN__: string;

export const FETCH_HELP_TITLE = 'Set up git access before Fetch on refresh';

export const FETCH_HELP_MARKDOWN: string = __FETCH_HELP_MARKDOWN__;
