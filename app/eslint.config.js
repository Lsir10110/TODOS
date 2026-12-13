'use strict';

const globals = require('globals');

const rules = {
  'no-undef': 'error',
  'no-unused-vars': ['error', {
    argsIgnorePattern: '^_',
    varsIgnorePattern: '^_',
    caughtErrors: 'none'
  }],
  'no-redeclare': 'error',
  'no-unreachable': 'error',
  'no-dupe-keys': 'error',
  'no-dupe-args': 'error',
  'no-func-assign': 'error',
  'no-obj-calls': 'error',
  'no-sparse-arrays': 'error',
  'no-unsafe-negation': 'error',
  'valid-typeof': 'error',
  'use-isnan': 'error',
  'eqeqeq': ['error', 'smart'],
  'no-var': 'error',
  'prefer-const': 'error',
  'no-implicit-globals': 'error',
  'no-throw-literal': 'error',
  'no-self-compare': 'error',
  'no-template-curly-in-string': 'error',
  'no-useless-return': 'error',
  'no-shadow-restricted-names': 'error',
  'no-constant-binary-expression': 'error',
  'default-case-last': 'error',
  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-wrappers': 'error',
  'no-proto': 'error',
  'no-return-assign': ['error', 'except-parens'],
  'radix': 'error',
  'no-unused-expressions': ['error', { allowShortCircuit: true, allowTernary: true }],
  'no-sequences': 'error',
  'no-lone-blocks': 'error',
  'no-caller': 'error',
  'no-extend-native': 'error',
  'no-with': 'error',
  'no-octal-escape': 'error',
  'no-unmodified-loop-condition': 'error',
  'no-useless-call': 'error',
  'no-useless-concat': 'error',
  'no-debugger': 'error',
  'no-alert': 'error',
  'no-empty': ['error', { allowEmptyCatch: true }],
  'no-extra-boolean-cast': 'error',
  'no-irregular-whitespace': 'error',
  'no-loss-of-precision': 'error',
  'no-unsafe-finally': 'error',
  'no-unsafe-optional-chaining': 'error',
  'no-useless-catch': 'error',
  'no-duplicate-case': 'error',
  'no-fallthrough': 'error'
};

module.exports = [
  {
    ignores: [
      'node_modules/**',
      'dist/**',
      'dist*/**',
      'release/**',
      '.shots*/**',
      '.selftest-data/**',
      '.uitest-data/**'
    ]
  },
  {
    files: ['eslint.config.js', 'main.js', 'main/**/*.js', 'preload.js', 'shared/**/*.js', 'dev/**/*.js', 'scripts/**/*.js', 'test/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'commonjs',
      globals: { ...globals.node }
    },
    rules
  },
  {
    files: ['renderer/**/*.js'],
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: 'script',
      globals: {
        ...globals.browser,
        TodoDates: 'readonly',
        TodoTasks: 'readonly',
        TodoMotion: 'readonly',
        TodoGeometry: 'readonly'
      }
    },
    rules
  }
];
