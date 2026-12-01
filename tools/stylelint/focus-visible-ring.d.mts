import type { Plugin } from 'stylelint';

export const ruleName: string;
export const messages: { rejected: (selector: string) => string };
declare const plugin: Plugin;
export default plugin;
