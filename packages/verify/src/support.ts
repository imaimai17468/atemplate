/**
 * atemplate が確かめた版の組み合わせ。版を上げるときはここだけを直す。
 * 出典は各項目の `source` にある。
 */
export const SUPPORT = {
  node: {
    minimum: '24.15.0',
    source: 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/getting-started/quickstart.md',
  },
  next: {
    major: 16,
    tested: '16.4.5',
    source: 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/getting-started/quickstart.md',
  },
  react: {
    minor: '19.3.0',
    tested: '19.3.1',
    source: 'https://raw.githubusercontent.com/arkorlab/reactive-state/main/docs/getting-started/quickstart.md',
  },
  reactiveState: {
    packageName: '@arkorlab/reactive-state',
    repository: 'arkorlab/reactive-state',
    docsPath: 'docs',
    /** atemplate の検証と計測で使うコミット。 */
    testedRef: '68a038d84d5bd34d53fa02a7b06cdea454b86cee',
  },
  upwind: {
    packages: [
      'upwind',
      '@stayingupwind/adapter',
      '@stayingupwind/runtime',
      '@stayingupwind/core',
      '@stayingupwind/sdk',
      '@stayingupwind/auth',
    ],
    repository: 'arkorlab/upwind',
    docsPath: 'web-site/src/content/docs',
    /** 0.4.0 のアダプタは Next.js 16.5 をビルドできない。0.5.0 は 16.2 から 16.5 をビルドする（release-status.md）。 */
    nextBelowForOldAdapter: { adapterBelow: '0.5.0', nextBelow: '16.5.0' },
    source: 'https://raw.githubusercontent.com/arkorlab/upwind/v0.5.0/web-site/src/content/docs/resources/release-status.md',
  },
  pstack: {
    tested: '0.15.51',
    install: {
      claudeCode: '/plugin marketplace add cursor/plugins && /plugin install pstack@cursor-plugins',
      cursor: '/add-plugin pstack',
      other: 'npx skills add backnotprop/pstack',
    },
  },
} as const;
