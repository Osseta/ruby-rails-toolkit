import tseslint from 'typescript-eslint';

export default tseslint.config(
    { ignores: ['out/**', '.vscode-test/**', 'eslint.config.mjs'] },
    ...tseslint.configs.recommendedTypeChecked,
    {
        files: ['**/*.ts'],
        languageOptions: {
            parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
        },
        rules: {
            '@typescript-eslint/no-floating-promises': 'error',
            '@typescript-eslint/naming-convention': ['warn', { selector: 'import', format: ['camelCase', 'PascalCase'] }],
            // Several public lifecycle methods (e.g. TreeDataProvider.refresh,
            // CommandStateManager.pollSessionStates) are async by contract and awaited
            // across the codebase/tests even though a given implementation currently has
            // no `await`. Enforcing require-await would force desyncing those public APIs
            // (a behaviour/contract change), so it is disabled here.
            '@typescript-eslint/require-await': 'off',
            curly: 'warn',
            eqeqeq: 'warn',
            'no-throw-literal': 'warn',
            semi: 'warn',
        },
    },
    {
        files: ['src/test/**'],
        rules: {
            '@typescript-eslint/no-explicit-any': 'off',
            '@typescript-eslint/no-unsafe-assignment': 'off',
            '@typescript-eslint/no-unsafe-member-access': 'off',
            '@typescript-eslint/no-unsafe-call': 'off',
            '@typescript-eslint/no-unsafe-return': 'off',
            '@typescript-eslint/no-unsafe-argument': 'off',
            '@typescript-eslint/unbound-method': 'off',
            '@typescript-eslint/no-floating-promises': 'off',
            '@typescript-eslint/require-await': 'off',
            // Test-only idioms: sinon stubbing frequently relies on `require()` of module
            // namespaces, `this` aliasing in mock constructors, loose function typings for
            // mocks, and rest/arguments usage. These are intentionally relaxed for tests.
            '@typescript-eslint/no-require-imports': 'off',
            '@typescript-eslint/no-unnecessary-type-assertion': 'off',
            '@typescript-eslint/no-this-alias': 'off',
            '@typescript-eslint/no-unsafe-function-type': 'off',
            '@typescript-eslint/no-unused-vars': 'off',
            'prefer-rest-params': 'off',
        },
    }
);
