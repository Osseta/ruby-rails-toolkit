import * as vscode from 'vscode';
import type { Command, ProcessState } from './types';

/**
 * Pure, side-effect-free functions that map a command's runtime {@link ProcessState}
 * to its TreeItem presentation (description, icon) and capability set (contextValue).
 *
 * These are extracted from `AppCommandTreeItem` so the state -> presentation logic can
 * be unit-tested in isolation and reused without constructing a TreeItem. Every function
 * takes the uniform signature `(cmd, state, currentWorkspaceHash)`; `computeDescription`
 * and `computeIcon` ignore `cmd` but keep the shared shape for consistency.
 */

/**
 * Determines whether a running process belongs to a different workspace than the current one.
 * @param state The process state.
 * @param currentWorkspaceHash The hash identifying the current workspace.
 * @returns True when the process exists and its workspace hash differs from the current workspace.
 */
export function isDifferentWorkspace(state: ProcessState, currentWorkspaceHash: string): boolean {
    return Boolean(state.exists && state.workspaceHash && state.workspaceHash !== currentWorkspaceHash);
}

/**
 * Computes the TreeItem description (the muted text after the label).
 *
 * Priority order (highest first): DIFFERENT WORKSPACE > FEATURE MISMATCH > DEBUGGING > CRASHED.
 * @param _cmd The command (unused; kept for a uniform signature).
 * @param state The process state.
 * @param currentWorkspaceHash The hash identifying the current workspace.
 * @returns The description string, or undefined when no special condition applies.
 */
export function computeDescription(_cmd: Command, state: ProcessState, currentWorkspaceHash: string): string | undefined {
    if (isDifferentWorkspace(state, currentWorkspaceHash)) {
        return '(DIFFERENT WORKSPACE)';
    }
    if (state.exists && state.forbiddenVarsMismatch) {
        return '(FEATURE MISMATCH)';
    }
    if (state.debugActive) {
        return '(DEBUGGING)';
    }
    if (state.terminationReason === 'crashed') {
        return '(CRASHED)';
    }
    return undefined;
}

/**
 * Computes the TreeItem icon (id + theme color) for a command's current state.
 *
 * Locked state wins first (spinner). Then running state selects a filled circle whose color
 * reflects different-workspace / feature-mismatch / debugging / running precedence. A crashed
 * (non-running) command shows the error icon; otherwise an outline circle.
 * @param _cmd The command (unused; kept for a uniform signature).
 * @param state The process state.
 * @param currentWorkspaceHash The hash identifying the current workspace.
 * @returns The ThemeIcon to display.
 */
export function computeIcon(_cmd: Command, state: ProcessState, currentWorkspaceHash: string): vscode.ThemeIcon {
    const differentWorkspace = isDifferentWorkspace(state, currentWorkspaceHash);

    if (state.isLocked) {
        if (state.exists) {
            // use orange colour as waiting to stop or debug
            return new vscode.ThemeIcon('loading~spin', new vscode.ThemeColor('appRunner.differentWorkspace.foreground'));
        }
        // use green as waiting to run
        return new vscode.ThemeIcon('loading~spin', new vscode.ThemeColor('appRunner.runningCommand.foreground'));
    }

    if (state.exists) {
        if (differentWorkspace) {
            // Orange icon for processes from different workspace
            return new vscode.ThemeIcon('circle-large-filled', new vscode.ThemeColor('appRunner.differentWorkspace.foreground'));
        }
        if (state.forbiddenVarsMismatch) {
            return new vscode.ThemeIcon('circle-large-filled', new vscode.ThemeColor('appRunner.forbiddenVarsMismatch.foreground'));
        }
        if (state.debugActive) {
            // Blue icon for processes with active debugging
            return new vscode.ThemeIcon('circle-large-filled', new vscode.ThemeColor('appRunner.debuggingActive.foreground'));
        }
        // Green icon for processes from current workspace
        return new vscode.ThemeIcon('circle-large-filled', new vscode.ThemeColor('appRunner.runningCommand.foreground'));
    }

    if (state.terminationReason === 'crashed') {
        return new vscode.ThemeIcon('testing-error-icon', new vscode.ThemeColor('errorForeground'));
    }

    return new vscode.ThemeIcon('circle-large-outline');
}

/**
 * Computes the ordered capability list used as the TreeItem contextValue (joined with ',').
 *
 * Order: canRun | canShowOutputCrashed | canShowOutputRunning, canStop, canDebug, then a
 * trailing canShowOutput whenever an output channel exists.
 * @param cmd The command (its commandType gates the debug capability).
 * @param state The process state.
 * @param currentWorkspaceHash The hash identifying the current workspace.
 * @returns The ordered list of capability tokens.
 */
export function computeCapabilities(cmd: Command, state: ProcessState, currentWorkspaceHash: string): string[] {
    const differentWorkspace = isDifferentWorkspace(state, currentWorkspaceHash);
    const capabilities: string[] = [];

    if (!state.exists) {
        // Process is not running
        if (state.terminationReason === 'crashed') {
            // Crashed: show output channel view button
            if (state.hasOutputChannel) {
                capabilities.push('canShowOutputCrashed');
            }
        } else {
            // Not crashed: show run button
            capabilities.push('canRun');
        }
    } else {
        // Process is running: show output channel button
        if (state.hasOutputChannel) {
            capabilities.push('canShowOutputRunning');
        }

        // Keep stop and debug capabilities for QuickPick menu (not for inline buttons)
        capabilities.push('canStop');

        // Add debug capability for ruby commands when running but not already debugging
        // Disable debug for processes from different workspaces
        if (cmd.commandType === 'ruby' && !state.debugActive && !differentWorkspace) {
            capabilities.push('canDebug');
        }
    }

    // Add general output capability for QuickPick menu
    if (state.hasOutputChannel) {
        capabilities.push('canShowOutput');
    }

    return capabilities;
}
