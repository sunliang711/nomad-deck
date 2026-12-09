import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

const inlineApiPathMessage = 'Call an endpoint function from src/api instead of writing /api/v1/ paths here.';

// Conservative baseline: errors are limited to rules whose violations are
// real bugs (hook call order). Everything else is reported as a warning so
// it can be paid down gradually without blocking CI.
export default tseslint.config(
  { ignores: ['dist/**', 'node_modules/**', 'scripts/**', 'test/**'] },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: 2022,
      sourceType: 'module',
      parserOptions: { ecmaFeatures: { jsx: true } },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'off',
    },
    plugins: {
      '@typescript-eslint': tseslint.plugin,
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
    },
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    // Every endpoint belongs in a module under src/api; only the request
    // client itself may write API paths.
    ignores: ['src/api/**', 'src/lib/api.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'Literal[value=/\\/api\\/v1\\//]', message: inlineApiPathMessage },
        { selector: 'TemplateElement[value.raw=/\\/api\\/v1\\//]', message: inlineApiPathMessage },
      ],
    },
  },
);
