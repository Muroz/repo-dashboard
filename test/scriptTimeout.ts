// A test that starts a check script under `tsx` pays for a fresh Node process
// and a full TypeScript load. Under `pnpm test`, with every worker busy, one run
// over the repo's own src/ took about 6 s, past Vitest's 5 s default. Every test
// file that starts a script sets this timeout with `vi.setConfig`, and
// test/scriptTimeout.test.ts checks that it does.
export const SCRIPT_TEST_TIMEOUT_MS = 60_000;
