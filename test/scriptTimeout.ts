// A test that starts a check script through tsx compiles the script and reads
// the repo in a child process. That takes seconds when the full suite loads the
// machine, past Vitest's 5-second default. Each such test file passes this to
// `vi.setConfig({ testTimeout })`; test/scriptTimeout.test.ts checks that.
export const SCRIPT_TEST_TIMEOUT_MS = 30_000;
