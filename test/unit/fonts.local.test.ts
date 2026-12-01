// ADR-0018 clauses 1 to 4 and ADR-0024: Inter ships as three bundled upright
// weights with its licence, assets/fonts/fonts.css alone declares them by
// sibling paths, the CSP allows fonts only from the app, and no renderer file
// names a font on a remote host.

import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { remoteFontOffences } from './helpers/fontSources';
import { rendererFiles } from './helpers/rendererFiles';

const FONTS_DIR = 'src/renderer/assets/fonts';
const FONTS_CSS = 'src/renderer/assets/fonts/fonts.css';

const WEIGHT_FILES: Record<string, string> = {
  '400': 'Inter-Regular.woff2',
  '500': 'Inter-Medium.woff2',
  '600': 'Inter-SemiBold.woff2',
};

describe('remoteFontOffences', () => {
  it.each([
    ['@import url("https://fonts.googleapis.com/css2?family=Inter");', ['@import', 'remote url()']],
    ["@import './other.css';", ['@import']],
    ['<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter">', ['<link> to a font']],
    ['<link rel="preload" href="./Inter.woff2" as="font">', ['<link> to a font']],
    ['<link rel="preload" href="./x.ttf">', ['<link> to a font']],
    ['<link rel="stylesheet" href="https://rsms.me/inter/inter.css">', ['<link> to a font']],
    ['<link rel="stylesheet" href="https://use.typekit.net/abc1234.css">', ['<link> to a font']],
    ["<link rel=stylesheet href='http://example.com/a.css'>", ['<link> to a font']],
    ['<link rel=stylesheet href=//example.com/a.css>', ['<link> to a font']],
    ['<LINK REL="stylesheet" HREF = "HTTPS://example.com/a.css">', ['<link> to a font']],
    ["<link rel=\"stylesheet\" href={'https://rsms.me/inter/inter.css'} />", ['<link> to a font']],
    ['<link rel="stylesheet" href={"//example.com/a.css"} />', ['<link> to a font']],
    ['<link rel="stylesheet" href={`https://example.com/a.css`} />', ['<link> to a font']],
    ["<link rel=\"stylesheet\" href = { 'http://example.com/a.css' } />", ['<link> to a font']],
    ['<link rel="stylesheet"\n  href="https://example.com/a.css">', ['<link> to a font']],
    ['<link title="a>b" rel="stylesheet" href="https://example.com/a.css">', ['<link> to a font']],
    ["<link title='a>b' rel='stylesheet' href='https://example.com/a.css'>", ['<link> to a font']],
    ['<link onLoad={() => setReady(true)} rel="stylesheet" href="https://example.com/a.css" />', ['<link> to a font']],
    ['<link onLoad={() => { if (a > b) go(); }} href="//example.com/a.css" />', ['<link> to a font']],
    ['<link title="a>b" rel="preload" href="./Inter.woff2">', ['<link> to a font']],
    ['<link title="a>b" rel="preload" href="./x.css" as="font">', ['<link> to a font']],
    ['<link rel="icon" href="./icon.png"><link rel="stylesheet" href="https://example.com/a.css">', ['<link> to a font']],
    ['<link rel="icon" href="./a.png">\n<link rel=preload href=./Inter.woff2>', ['<link> to a font']],
    ['<link onLoad={() => { go(); } || a > b} href="//example.com/a.css" />', ['<link> to a font']],
    ['<link onLoad={() => { if (a) { b(); } }} data-x={c > d} href="https://example.com/a.css" />', ['<link> to a font']],
    ['<link title={`${a}>`} href="https://example.com/a.css" />', ['<link> to a font']],
    ['<link rel="preload" data-x={ href="./Inter.woff2">', ['<link> to a font']],
    ['<link rel="preload" data-x=} href="./Inter.woff2">', ['<link> to a font']],
    ['<link rel="preload" title=it\'s href="./Inter.woff2">', ['<link> to a font']],
    ['<link rel="preload" href="./Inter.woff2"', ['<link> to a font']],
    ["src: url('http://example.com/Inter.woff2');", ['remote url()']],
    ['src: url(https://example.com/Inter.woff2);', ['remote url()']],
    ['src: url( "//example.com/Inter.woff2" );', ['remote url()']],
    ["const style = { backgroundImage: 'url(HTTPS://example.com/a.png)' };", ['remote url()']],
  ])('flags %s', (text, offences) => {
    expect(remoteFontOffences(text)).toEqual(offences);
  });

  it.each([
    '<link rel="stylesheet" href="./renderer.css" />',
    '<link rel="icon" href="/icon.png" data-src="https://example.com/">',
    '<link rel="icon" data-href="https://example.com/">',
    '<link rel="icon" xlink:href="//example.com/">',
    `<link rel="icon" :href="'https://example.com/'">`,
    '<link rel="icon" href={"./icon.png"} />',
    '<link rel="icon" title="a>b" href="./icon.png">',
    '<link rel="icon" href="./icon.png"><a href="https://example.com/">font</a>',
    '<link rel="icon" href="./a.png"><link rel="icon" href="./b.png">',
    // A stray quote or brace must not stretch the tag over the <a> that follows.
    '<link rel="icon" title=it\'s href="./a.png"><a href="https://example.com/">font</a>',
    '<link rel="icon" title=it\'s href="./a.png"><a href=\'https://example.com/\'>font</a>',
    '<link rel="icon" data-x={ href="./a.png"><a href="https://example.com/">font</a>',
    '<link rel="icon" data-x=} href="./a.png"><a href="https://example.com/">font</a>',
    '<link rel="icon" data-x={ href="./a.png"><a href={"https://example.com/"}>font</a>',
    'src: url("./Inter-Regular.woff2") format("woff2");',
    "import './assets/fonts/fonts.css';",
    'const docs = "https://example.com/";',
  ])('passes %s', (text) => {
    expect(remoteFontOffences(text)).toEqual([]);
  });

  // Each stray quote or brace after an attribute that holds a `>`. The tag must
  // run past that `>` to the remote href, yet stop before a later <a>.
  // EARLY_GT holds a pair of each quote kind, closed before a non-word
  // character, so a later stray of the same kind must not send the scan back
  // to it.
  const EARLY_GT = [
    ...['"', "'", '`'].flatMap((q) => [
      `title=${q}a>b${q}`,
      `title={${q}a>b${q}}`,
      `onLoad={() => go(${q}a>b${q})}`,
      `onLoad={() => go(${q}a>b${q}, x)}`,
      `data-x={[${q}a>b${q}]}`,
      `onLoad={() => { x = ${q}a>b${q}; }}`,
      `data-x={{ ${q}a>b${q}: 1 }}`,
      `data-x={${q}a>b${q}/2}`,
    ]),
    'onLoad={() => a > b}',
  ];
  const STRAYS = ["title=it's", 'title=it"s', 'title=it`s', 'data-x={', 'data-x=}'];
  const strayCases = EARLY_GT.flatMap((early) => STRAYS.map((stray) => `${early} ${stray}`));

  // With no `>` after the stray, the tag runs to the end of the text. A bare
  // ./x.ttf loses its last letter if the tag stops one short.
  it.each(STRAYS.flatMap((stray) => [`<link ${stray} href="https://example.com/a.css"`, `<link ${stray} href=./x.ttf`]))(
    'flags %s with no closing >',
    (text) => {
      expect(remoteFontOffences(text)).toEqual(['<link> to a font']);
    },
  );

  it.each(strayCases)('flags a remote href after %s', (attributes) => {
    expect(remoteFontOffences(`<link ${attributes} rel="stylesheet" href="https://example.com/a.css">`)).toEqual([
      '<link> to a font',
    ]);
  });

  it.each(strayCases)('stops the tag before a later <a> after %s', (attributes) => {
    expect(
      remoteFontOffences(`<link ${attributes} rel="icon" href="./a.png"><a href="https://example.com/">font</a>`),
    ).toEqual([]);
  });

  it('ends the tag after the earliest stray when there are several', () => {
    expect(
      remoteFontOffences(`<link data-x=} title=it's href="./a.png"><a href='https://example.com/'>font</a>`),
    ).toEqual([]);
  });
});

describe('renderer font sources', () => {
  it('names no remote font in any .css, .tsx or .html file under src/renderer', () => {
    const files = rendererFiles(['.css', '.tsx', '.html']);
    expect(files).toContain(FONTS_CSS);
    expect(files).toContain('src/renderer/index.html');
    const offences = files.flatMap((file) =>
      remoteFontOffences(readFileSync(file, 'utf8')).map((offence) => `${file}: ${offence}`),
    );
    expect(offences).toEqual([]);
  });

  it('declares @font-face only in assets/fonts/fonts.css', () => {
    const declaring = rendererFiles(['']).filter((file) => /@font-face/i.test(readFileSync(file, 'utf8')));
    expect(declaring).toEqual([FONTS_CSS]);
  });

  it('loads assets/fonts/fonts.css from the renderer entry', () => {
    expect(readFileSync('src/renderer/renderer.ts', 'utf8')).toMatch(/^import '\.\/assets\/fonts\/fonts\.css';$/m);
  });

  it('keeps no stylesheet at the old styles/fonts.css path', () => {
    expect(existsSync('src/renderer/styles/fonts.css')).toBe(false);
  });

  it("allows fonts only from the app, by font-src 'self' in the page's CSP", () => {
    const html = readFileSync('src/renderer/index.html', 'utf8');
    const csp = /http-equiv="Content-Security-Policy"\s+content="([^"]+)"/.exec(html)?.[1] ?? '';
    const fontSrc = csp
      .split(';')
      .map((part) => part.trim().split(/\s+/))
      .find(([name]) => name === 'font-src');
    expect(fontSrc).toEqual(['font-src', "'self'"]);
  });
});

describe('fonts.css', () => {
  const faces = postcss
    .parse(readFileSync(FONTS_CSS, 'utf8'))
    .nodes.filter((node) => node.type === 'atrule' && node.name === 'font-face')
    .map((node) => {
      const descriptors = new Map<string, string>();
      if (node.type === 'atrule') node.walkDecls((decl) => void descriptors.set(decl.prop, decl.value.trim()));
      return descriptors;
    });

  it('holds one rule for each weight 400, 500 and 600', () => {
    expect(faces.map((face) => face.get('font-weight'))).toEqual(['400', '500', '600']);
  });

  it.each([
    ['font-family', '"Inter"'],
    ['font-style', 'normal'],
    ['font-display', 'block'],
  ])('sets %s to %s in every rule', (descriptor, value) => {
    for (const face of faces) expect(face.get(descriptor)).toBe(value);
  });

  it('points each src at the sibling .woff2 file for its weight, as ./<name>', () => {
    for (const face of faces) {
      const src = face.get('src') ?? '';
      const match = /^url\("\.\/([^"/]+\.woff2)"\) format\("woff2"\)$/.exec(src);
      expect(match, src).not.toBeNull();
      const name = match?.[1] ?? '';
      expect(name).toBe(WEIGHT_FILES[face.get('font-weight') ?? '']);
      expect(statSync(path.join(FONTS_DIR, name), { throwIfNoEntry: false })?.isFile(), name).toBe(true);
    }
  });

  it('names no http: or https: source', () => {
    for (const face of faces) expect(face.get('src') ?? '').not.toMatch(/url\(\s*['"]?\s*https?:/i);
  });
});

// macOS writes .DS_Store and ._* files into folders a developer opens in
// Finder. The build's font glob skips dotfiles, so the folder check does too.
function visibleEntries(dir: string): string[] {
  return readdirSync(dir)
    .filter((name) => !name.startsWith('.'))
    .sort();
}

describe('visibleEntries', () => {
  it.each(['.DS_Store', '._Inter-Regular.woff2', '.gitkeep'])('skips %s', (hidden) => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fonts-'));
    try {
      writeFileSync(path.join(dir, 'Inter-Regular.woff2'), '');
      writeFileSync(path.join(dir, hidden), '');
      expect(visibleEntries(dir)).toEqual(['Inter-Regular.woff2']);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });
});

describe('the fonts folder', () => {
  it('holds exactly the three weights, OFL.txt and fonts.css', () => {
    expect(visibleEntries(FONTS_DIR)).toEqual([...Object.values(WEIGHT_FILES), 'OFL.txt', 'fonts.css'].sort());
  });

  it('holds the SIL Open Font License', () => {
    expect(readFileSync(path.join(FONTS_DIR, 'OFL.txt'), 'utf8')).toContain('SIL Open Font License, Version 1.1');
  });

  // The upright latin file for each weight from @fontsource/inter, which
  // scripts/copy-inter-fonts.mts copies. A swapped, italic or variable file fails.
  it.each(Object.entries(WEIGHT_FILES))('holds the upright weight %s as %s', (weight, name) => {
    const bundled = readFileSync(path.join(FONTS_DIR, name));
    const source = readFileSync(`node_modules/@fontsource/inter/files/inter-latin-${weight}-normal.woff2`);
    expect(bundled.subarray(0, 4).toString('latin1')).toBe('wOF2');
    expect(bundled.equals(source)).toBe(true);
  });
});
