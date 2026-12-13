import firebaseRulesPlugin from '@firebase/eslint-plugin-security-rules';

export default [
  {
    ignores: ['dist/**/*', 'node_modules/**/*', 'js/**/*', 'data/**/*', 'lib/**/*', 'netlify/**/*', 'tests/**/*', 'scripts/**/*', 'server.js', 'storage.rules', 'firestore.rules.test.ts'],
  },
  firebaseRulesPlugin.configs['flat/recommended'],
];
