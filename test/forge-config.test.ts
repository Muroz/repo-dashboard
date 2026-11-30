import { describe, expect, it } from 'vitest';
import config, { ignoreFile } from '../forge.config';

describe('forge.config ignore filter', () => {
  it('uses ignoreFile for the packaged app', () => {
    expect(config.packagerConfig.ignore).toBe(ignoreFile);
  });

  it.each([
    { file: '', ignored: false },
    { file: '/package.json', ignored: false },
    { file: '/dist', ignored: false },
    { file: '/dist/main.js', ignored: false },
    { file: '/dist/main/main.js', ignored: false },
    { file: '/node_modules/x', ignored: true },
    { file: '/node_modules', ignored: true },
    { file: '/src/main.ts', ignored: true },
    { file: '/distfoo', ignored: true },
    { file: '/package.json.bak', ignored: true },
    { file: '/forge.config.ts', ignored: true },
    { file: '/src/dist/x.js', ignored: true },
    { file: '/out/Repo Dashboard-darwin-arm64', ignored: true },
  ])('ignores $file: $ignored', ({ file, ignored }) => {
    expect(ignoreFile(file)).toBe(ignored);
  });
});
