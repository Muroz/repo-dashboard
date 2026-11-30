import type { Config } from 'stylelint';

declare const config: Config & { ignoreFiles: string[] };
export default config;
