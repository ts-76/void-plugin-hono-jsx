import { defineConfig } from 'vite-plus';

export default defineConfig({
  lint: {
    ignorePatterns: ['**/dist/**', '**/node_modules/**', '**/.void/**', '**/.wrangler/**'],
  },
  fmt: {
    printWidth: 100,
    tabWidth: 2,
    semi: true,
    singleQuote: true,
    sortPackageJson: false,
    embeddedLanguageFormatting: 'off',
    ignorePatterns: [
      '**/*.md',
      '**/package-lock.json',
      '**/void.lock.json',
      'scripts/release/*.json',
      'packages/void-plugin-hono-jsx/src/theme/**',
      '**/dist/**',
      '**/node_modules/**',
      '**/.void/**',
      '**/.wrangler/**',
      '**/*.mdx',
      '**/*.yaml',
      '**/*.yml',
      '**/*.lock',
      '**/.beads/**',
    ],
  },
});
