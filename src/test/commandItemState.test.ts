import * as assert from 'assert';
import * as vscode from 'vscode';
import type { Command, ProcessState } from '../types';
import { computeDescription, computeIcon, computeCapabilities, isDifferentWorkspace } from '../commandItemState';

suite('commandItemState pure functions', () => {
    const CURRENT = 'current-hash';

    const rubyCommand: Command = {
        code: 'RUBY',
        description: 'Ruby Command',
        command: 'rails server',
        commandType: 'ruby'
    };

    const shellCommand: Command = {
        code: 'SHELL',
        description: 'Shell Command',
        command: 'echo hi',
        commandType: 'shell'
    };

    const baseState: ProcessState = {
        exists: false,
        debugActive: false,
        terminationReason: 'none',
        hasOutputChannel: false,
        isLocked: false,
        forbiddenVarsMismatch: false
    };

    function state(overrides: Partial<ProcessState>): ProcessState {
        return { ...baseState, ...overrides };
    }

    suite('isDifferentWorkspace', () => {
        test('true only when exists, has a hash, and hash differs', () => {
            assert.strictEqual(isDifferentWorkspace(state({ exists: true, workspaceHash: 'other' }), CURRENT), true);
        });

        test('false when not running even if hash differs', () => {
            assert.strictEqual(isDifferentWorkspace(state({ exists: false, workspaceHash: 'other' }), CURRENT), false);
        });

        test('false when hash matches current', () => {
            assert.strictEqual(isDifferentWorkspace(state({ exists: true, workspaceHash: CURRENT }), CURRENT), false);
        });

        test('false when no workspace hash', () => {
            assert.strictEqual(isDifferentWorkspace(state({ exists: true }), CURRENT), false);
        });
    });

    suite('computeDescription priority order', () => {
        test('DIFFERENT WORKSPACE beats FEATURE MISMATCH, DEBUGGING and CRASHED', () => {
            const s = state({
                exists: true,
                workspaceHash: 'other',
                forbiddenVarsMismatch: true,
                debugActive: true,
                terminationReason: 'crashed'
            });
            assert.strictEqual(computeDescription(rubyCommand, s, CURRENT), '(DIFFERENT WORKSPACE)');
        });

        test('FEATURE MISMATCH beats DEBUGGING and CRASHED (same workspace)', () => {
            const s = state({
                exists: true,
                workspaceHash: CURRENT,
                forbiddenVarsMismatch: true,
                debugActive: true,
                terminationReason: 'crashed'
            });
            assert.strictEqual(computeDescription(rubyCommand, s, CURRENT), '(FEATURE MISMATCH)');
        });

        test('DEBUGGING beats CRASHED', () => {
            const s = state({ exists: true, debugActive: true, terminationReason: 'crashed' });
            assert.strictEqual(computeDescription(rubyCommand, s, CURRENT), '(DEBUGGING)');
        });

        test('DEBUGGING can apply even when not running', () => {
            const s = state({ exists: false, debugActive: true });
            assert.strictEqual(computeDescription(rubyCommand, s, CURRENT), '(DEBUGGING)');
        });

        test('CRASHED when not running and crashed', () => {
            const s = state({ exists: false, terminationReason: 'crashed' });
            assert.strictEqual(computeDescription(rubyCommand, s, CURRENT), '(CRASHED)');
        });

        test('feature mismatch ignored when not running', () => {
            const s = state({ exists: false, forbiddenVarsMismatch: true });
            assert.strictEqual(computeDescription(rubyCommand, s, CURRENT), undefined);
        });

        test('undefined when no special condition', () => {
            assert.strictEqual(computeDescription(rubyCommand, state({ exists: true, workspaceHash: CURRENT }), CURRENT), undefined);
        });
    });

    suite('computeIcon', () => {
        test('locked + running -> orange spinner', () => {
            const icon = computeIcon(rubyCommand, state({ isLocked: true, exists: true }), CURRENT);
            assert.strictEqual(icon.id, 'loading~spin');
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'appRunner.differentWorkspace.foreground');
        });

        test('locked + not running -> green spinner', () => {
            const icon = computeIcon(rubyCommand, state({ isLocked: true, exists: false }), CURRENT);
            assert.strictEqual(icon.id, 'loading~spin');
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'appRunner.runningCommand.foreground');
        });

        test('locked wins over crashed', () => {
            const icon = computeIcon(rubyCommand, state({ isLocked: true, exists: false, terminationReason: 'crashed' }), CURRENT);
            assert.strictEqual(icon.id, 'loading~spin');
        });

        test('running different workspace -> filled circle, orange', () => {
            const icon = computeIcon(rubyCommand, state({ exists: true, workspaceHash: 'other' }), CURRENT);
            assert.strictEqual(icon.id, 'circle-large-filled');
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'appRunner.differentWorkspace.foreground');
        });

        test('running feature mismatch -> filled circle, mismatch color', () => {
            const icon = computeIcon(rubyCommand, state({ exists: true, workspaceHash: CURRENT, forbiddenVarsMismatch: true }), CURRENT);
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'appRunner.forbiddenVarsMismatch.foreground');
        });

        test('running debugging -> filled circle, debugging color', () => {
            const icon = computeIcon(rubyCommand, state({ exists: true, debugActive: true }), CURRENT);
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'appRunner.debuggingActive.foreground');
        });

        test('running normal -> filled circle, running color', () => {
            const icon = computeIcon(rubyCommand, state({ exists: true }), CURRENT);
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'appRunner.runningCommand.foreground');
        });

        test('crashed (not running) -> error icon', () => {
            const icon = computeIcon(rubyCommand, state({ exists: false, terminationReason: 'crashed' }), CURRENT);
            assert.strictEqual(icon.id, 'testing-error-icon');
            assert.strictEqual((icon.color as vscode.ThemeColor & { id: string }).id, 'errorForeground');
        });

        test('stopped -> outline circle', () => {
            const icon = computeIcon(rubyCommand, state({ exists: false }), CURRENT);
            assert.strictEqual(icon.id, 'circle-large-outline');
        });
    });

    suite('computeCapabilities', () => {
        test('not running, not crashed -> canRun', () => {
            assert.deepStrictEqual(computeCapabilities(shellCommand, state({ exists: false }), CURRENT), ['canRun']);
        });

        test('crashed with output -> canShowOutputCrashed,canShowOutput', () => {
            const caps = computeCapabilities(rubyCommand, state({ exists: false, terminationReason: 'crashed', hasOutputChannel: true }), CURRENT);
            assert.deepStrictEqual(caps, ['canShowOutputCrashed', 'canShowOutput']);
        });

        test('crashed without output -> empty', () => {
            const caps = computeCapabilities(rubyCommand, state({ exists: false, terminationReason: 'crashed', hasOutputChannel: false }), CURRENT);
            assert.deepStrictEqual(caps, []);
        });

        test('running ruby same workspace with output -> full set in order', () => {
            const caps = computeCapabilities(rubyCommand, state({ exists: true, hasOutputChannel: true, workspaceHash: CURRENT }), CURRENT);
            assert.deepStrictEqual(caps, ['canShowOutputRunning', 'canStop', 'canDebug', 'canShowOutput']);
        });

        test('running ruby without output -> canStop,canDebug', () => {
            const caps = computeCapabilities(rubyCommand, state({ exists: true, hasOutputChannel: false }), CURRENT);
            assert.deepStrictEqual(caps, ['canStop', 'canDebug']);
        });

        test('running shell -> no canDebug', () => {
            const caps = computeCapabilities(shellCommand, state({ exists: true, hasOutputChannel: true }), CURRENT);
            assert.deepStrictEqual(caps, ['canShowOutputRunning', 'canStop', 'canShowOutput']);
        });

        test('running ruby debugging -> no canDebug', () => {
            const caps = computeCapabilities(rubyCommand, state({ exists: true, debugActive: true, hasOutputChannel: true }), CURRENT);
            assert.deepStrictEqual(caps, ['canShowOutputRunning', 'canStop', 'canShowOutput']);
        });

        test('running ruby different workspace -> no canDebug', () => {
            const caps = computeCapabilities(rubyCommand, state({ exists: true, workspaceHash: 'other', hasOutputChannel: true }), CURRENT);
            assert.deepStrictEqual(caps, ['canShowOutputRunning', 'canStop', 'canShowOutput']);
        });
    });
});
