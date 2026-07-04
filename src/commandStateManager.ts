import * as vscode from 'vscode';
import { ProcessTracker } from './processTracker';
import { FileLockManager } from './fileLockManager';
import type { Command, ProcessState } from './types';
import { defaultProcessState } from './types';
import { getLogger } from './logger';
import { getFeatureStateManager, loadAppConfig } from './appCommand';

/**
 * Manages the enabled/disabled state of command buttons in the AppRunner TreeView.
 * Uses ProcessTracker to determine running state and termination reasons.
 * Notifies the TreeView via an onUpdate callback.
 */
export class CommandStateManager {
    private buttonStates: Record<string, ProcessState> = {};
    private commands: Command[];
    private pollingInterval: ReturnType<typeof setInterval> | null = null;
    private onUpdate: () => void;
    private logger = getLogger();
    private activeDebugSessions: Map<string, vscode.DebugSession> = new Map();

    constructor({ onUpdate }: { onUpdate: () => void }, commands: Command[]) {
        this.onUpdate = onUpdate;
        this.commands = commands;
        this.logger.debug('CommandStateManager constructor called', { commandCount: commands.length });

        // Start polling immediately to ensure pollingInterval is set
        this.startPolling();

        // Initialize states asynchronously (fire-and-forget: constructors cannot await).
        void this.init();
    }

    private async init() {
        this.logger.info('Initializing CommandStateManager');
        await this.pollSessionStates();
        this.onUpdate();
        this.logger.debug('CommandStateManager initialization complete');
    }

    private async pollSessionStates() {
        // this.logger.debug('Polling session states', {
        //     commandCount: this.commands.length
        // });
        let hasChanged = false;

        this.commands.forEach((cmd) => {
            const exists = ProcessTracker.isRunning(cmd.code);
            let terminationReason = ProcessTracker.getTerminationReason(cmd.code);
            const hasOutputChannel = ProcessTracker.hasOutputChannel(cmd.code);
            const isLocked = FileLockManager.isLocked(cmd.code);
            const processWorkspaceHash = ProcessTracker.getWorkspaceHash(cmd.code);
            
            // Check if there's an active debug session for this command
            const debugActive = this.isDebugSessionActive(cmd.code);
            
            // Check if forbidden vars have changed since process was started
            const forbiddenVarsMismatch = exists ? this.hasForbiddenVarsMismatch(cmd.code) : false;
            
            // If termination reason is crashed but there's no output channel, change to none
            if (terminationReason === 'crashed' && !hasOutputChannel) {
                this.logger.info(`Command ${cmd.code}: changing termination reason from 'crashed' to 'none' (no output channel)`);
                terminationReason = 'none';
                ProcessTracker.setTerminationReason(cmd.code, 'none');
            }
            
            if (this.setButtonState(cmd.code, { 
                exists, 
                debugActive,
                terminationReason,
                hasOutputChannel,
                isLocked,
                workspaceHash: processWorkspaceHash,
                forbiddenVarsMismatch
            })) { hasChanged = true; }
        });
        if (hasChanged) {
            this.updateTreeView();
        }
    }

    private startPolling() {
        this.logger.info('Starting CommandStateManager polling (2 second interval)');
        this.pollingInterval = setInterval(() => { void this.pollSessionStates(); }, 2000);
    }

    /**
     * Enables or disables background polling. Idempotent in both directions.
     *
     * Disabling clears the polling interval (so a hidden view stops doing work).
     * Enabling from a stopped state restarts the interval AND fires one immediate
     * poll so the view is up to date the moment it becomes visible again.
     * @param enabled Whether polling should be active
     */
    public setPollingEnabled(enabled: boolean): void {
        if (enabled) {
            if (this.pollingInterval) {
                // Already polling: no-op.
                return;
            }
            this.logger.debug('Enabling CommandStateManager polling');
            this.startPolling();
            // Refresh immediately so a re-shown view does not wait a full interval.
            void this.pollSessionStates();
        } else {
            if (!this.pollingInterval) {
                // Already stopped: no-op.
                return;
            }
            this.logger.debug('Disabling CommandStateManager polling');
            clearInterval(this.pollingInterval);
            this.pollingInterval = null;
        }
    }

    private setButtonState(code: string, state: ProcessState): boolean {
        const previousState = this.buttonStates[code];
        this.buttonStates[code] = state;
        
        const stateChanged = (!previousState || 
            previousState.exists !== state.exists ||
            previousState.debugActive !== state.debugActive ||
            previousState.terminationReason !== state.terminationReason ||
            previousState.isLocked !== state.isLocked ||
            previousState.forbiddenVarsMismatch !== state.forbiddenVarsMismatch);

        if (stateChanged) {
            this.logger.debug(`Command ${code} state changed`, {
                previous: previousState,
                current: state
            });
            return true;
        } else {
            return false;
        }
    }

    public getButtonState(code: string): ProcessState {
        return this.buttonStates[code] || defaultProcessState;
    }

    public getButtonStates(): Record<string, ProcessState> {
        return this.buttonStates;
    }

    /**
     * Forces an immediate poll of session states and updates the tree view.
     * Useful for showing immediate state changes like lock acquisition.
     */
    public async forceUpdate(): Promise<void> {
        this.logger.debug('Force updating CommandStateManager');
        await this.pollSessionStates();
    }

    private updateTreeView() {
        this.logger.debug('Updating tree view');
        this.onUpdate();
    }

    /**
     * Replaces the tracked command list (e.g. after the user edits app_commands.jsonc
     * and refreshes). Triggers an immediate poll so newly added commands get state.
     * @param commands The reloaded command list
     */
    public setCommands(commands: Command[]): void {
        this.logger.debug('Updating CommandStateManager command list', { commandCount: commands.length });
        this.commands = commands;
        // Fire-and-forget: refresh state in the background so new commands are picked up
        // immediately without blocking the synchronous refresh() caller.
        void this.pollSessionStates();
    }

    public dispose() {
        this.logger.info('Disposing CommandStateManager');
        if (this.pollingInterval) {
            clearInterval(this.pollingInterval);
            this.pollingInterval = null;
            this.logger.debug('Polling interval cleared');
        }
    }

    /**
     * Registers a debug session for a command.
     * @param commandCode The command code
     * @param session The debug session
     */
    public registerDebugSession(commandCode: string, session: vscode.DebugSession): void {
        this.activeDebugSessions.set(commandCode, session);
        this.logger.debug(`Registered debug session for ${commandCode}`, { sessionId: session.id });
        // Fire-and-forget: refresh state in the background; the debug-session event
        // handler must not block on the poll completing.
        void this.pollSessionStates(); // Update states immediately
    }

    /**
     * Unregisters a debug session for a command.
     * @param session The debug session
     */
    public unregisterDebugSession(session: vscode.DebugSession): void {
        // Find the command code for this session
        for (const [commandCode, storedSession] of this.activeDebugSessions.entries()) {
            if (storedSession.id === session.id) {
                this.activeDebugSessions.delete(commandCode);
                this.logger.debug(`Unregistered debug session for ${commandCode}`, { sessionId: session.id });
                // Fire-and-forget: refresh state in the background; the debug-session event
                // handler must not block on the poll completing.
                void this.pollSessionStates(); // Update states immediately
                break;
            }
        }
    }

    /**
     * Checks if a debug session is active for a command.
     * @param commandCode The command code
     * @returns True if debug session is active
     */
    private isDebugSessionActive(commandCode: string): boolean {
        const session = this.activeDebugSessions.get(commandCode);
        if (!session) {
            return false;
        }

        // Check if session is for rdbg and matches our command
        const isRdbgSession = session.type === 'rdbg';
        const matchesCommand = session.name.includes(`(${commandCode})`);
        
        return isRdbgSession && matchesCommand;
    }

    /**
     * Gets the active debug session for a command, if any.
     * @param commandCode The command code
     * @returns The debug session or undefined
     */
    public getDebugSession(commandCode: string): vscode.DebugSession | undefined {
        return this.activeDebugSessions.get(commandCode);
    }

    /**
     * Gets additional forbidden environment variables based on feature states.
     * @returns Array of environment variable names to exclude from process spawning
     */
    private getCurrentAdditionalForbiddenVars(): string[] {
        const featureStateManager = getFeatureStateManager();
        if (!featureStateManager) {
            return [];
        }

        const config = loadAppConfig();
        const features = config.features || [];
        
        return featureStateManager.getForbiddenEnvironmentVariables(features);
    }

    /**
     * Compares current additional forbidden vars with those used when process was started.
     * @param code Command code
     * @returns true if forbidden vars have changed since process start
     */
    private hasForbiddenVarsMismatch(code: string): boolean {
        const currentForbiddenVars = this.getCurrentAdditionalForbiddenVars();
        const storedForbiddenVars = ProcessTracker.getAdditionalForbiddenVars(code);
        
        // Compare arrays - they mismatch if different lengths or different elements
        if (currentForbiddenVars.length !== storedForbiddenVars.length) {
            return true;
        }
        
        // Sort both arrays to ensure consistent comparison
        const currentSorted = [...currentForbiddenVars].sort();
        const storedSorted = [...storedForbiddenVars].sort();
        
        for (let i = 0; i < currentSorted.length; i++) {
            if (currentSorted[i] !== storedSorted[i]) {
                return true;
            }
        }
        
        return false;
    }
}
