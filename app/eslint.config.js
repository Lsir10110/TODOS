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
  'use-isnan': 'error'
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
    files: ['eslint.config.js', 'main.js', 'preload.js', 'shared/**/*.js', 'dev/**/*.js', 'scripts/**/*.js', 'test/**/*.js'],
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
