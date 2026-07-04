import * as vscode from 'vscode';
import { runCommand, stopCommand, debugCommand, loadAppConfig, stopAllCommands, runAndDebugCommand, appCommandsFileExists, getDefaultAppConfig, setOnLockAcquiredCallback } from './appCommand';
import { ProcessTracker } from './processTracker';
import { CommandStateManager } from './commandStateManager';
import type { Command, ProcessState } from './types';
import { defaultProcessState } from './types';
import { workspaceHash } from './utils';
import { getLogger } from './logger';
import { computeDescription, computeIcon, computeCapabilities, isDifferentWorkspace } from './commandItemState';

// Global reference to the CommandStateManager for debug session checking
let globalCommandStateManager: CommandStateManager | undefined;

/**
 * Gets the global CommandStateManager instance.
 * @returns The CommandStateManager instance or undefined if not initialized
 */
export function getGlobalCommandStateManager(): CommandStateManager | undefined {
    return globalCommandStateManager;
}

/**
 * Represents a single command in the App Runner TreeView, with state-based icon, label, tooltip, and context value.
 */
export class AppCommandTreeItem extends vscode.TreeItem {
    public readonly code: string;
    public readonly running: boolean;
    public readonly cmd: Command;

    constructor(cmd: Command, state?: ProcessState) {
        // Provide default state if not supplied
        const safeState = state || defaultProcessState;
        // Set label from command description
        super(cmd.description, vscode.TreeItemCollapsibleState.None);
        this.cmd = cmd;
        this.code = cmd.code;
        this.running = safeState.exists;

        // Derive presentation and capabilities from the pure state functions so this
        // logic can be unit-tested in isolation and reused without a TreeItem.
        const currentWorkspace = workspaceHash();
        const differentWorkspace = isDifferentWorkspace(safeState, currentWorkspace);

        this.description = computeDescription(cmd, safeState, currentWorkspace);
        this.iconPath = computeIcon(cmd, safeState, currentWorkspace);
        this.contextValue = computeCapabilities(cmd, safeState, currentWorkspace).join(',');

        // Set tooltip
        let tooltipText = `${cmd.description}\n${cmd.command}`;
        if (differentWorkspace) {
            tooltipText += '\n⚠️ Running in different workspace';
        }
        this.tooltip = tooltipText;
        // No command property set, so clicking does nothing (allows for selection/focus)
    }
}

/**
 * Provides a TreeView-based UI for running, stopping, and debugging the Rails server using VS Code native UI components.
 * Implements vscode.TreeDataProvider to supply tree items and handle refreshes.
 */
export class AppRunnerTreeDataProvider implements vscode.TreeDataProvider<AppCommandTreeItem> {
    private _onDidChangeTreeData: vscode.EventEmitter<AppCommandTreeItem | null | undefined> = new vscode.EventEmitter<AppCommandTreeItem | null | undefined>();
    readonly onDidChangeTreeData: vscode.Event<AppCommandTreeItem | null | undefined> = this._onDidChangeTreeData.event;
    private commands: Command[] = [];
    private logger = getLogger();

    constructor() {
        this.logger.info('Creating AppRunnerTreeDataProvider');
        // Fire-and-forget: constructors cannot await; refresh reloads config and lazily
        // creates the CommandStateManager.
        void this.refresh();
    }

    public state(commandCode: string): ProcessState {
        return this.getStateManager()?.getButtonState(commandCode) || defaultProcessState;
    }

    /**
     * Gets the CommandStateManager instance.
     * @returns The CommandStateManager instance
     */
    public getStateManager(): CommandStateManager | undefined {
        return getGlobalCommandStateManager();
    }

    /**
     * Refreshes the command list and state, and updates the TreeView.
     * Called internally and can be triggered by commands or events.
     */
    async refresh(): Promise<void> {
        this.logger.debug('Refreshing AppRunnerTreeDataProvider');
        const config = loadAppConfig();
        this.commands = config.commands;
        this.logger.debug('Loaded app config', { commandCount: this.commands.length });

        const stateManager = this.getStateManager();
        if (!stateManager) {
          globalCommandStateManager = new CommandStateManager({
              onUpdate: () => {
                  this.logger.debug('CommandStateManager triggered tree view update');
                  this._onDidChangeTreeData.fire(null);
              }
          }, this.commands);
        } else {
          // Manager already exists: update its command list so newly added/removed
          // commands from the reloaded config are tracked (not just the original list).
          stateManager.setCommands(this.commands);
        }

        this.logger.debug('AppRunnerTreeDataProvider refresh complete');
    }

    /**
     * Forces an immediate state update to reflect changes like lock acquisition.
     * Useful for showing loading spinners immediately when operations start.
     */
    async forceUpdate(): Promise<void> {
      await this.getStateManager()?.forceUpdate();
    }

    /**
     * Returns the TreeItem representation for a given element.
     * Required by vscode.TreeDataProvider. VS Code calls this method to obtain the UI representation (label, icon, tooltip, etc.) for each element in the tree.
     * @param element The AppCommandTreeItem to represent
     * @returns The TreeItem for the given element
     */
    getTreeItem(element: AppCommandTreeItem): vscode.TreeItem {
        return element;
    }

    /**
     * Returns the children of a given element or root elements if no element is provided.
     * Required by vscode.TreeDataProvider. VS Code calls this method to build the tree structure, recursively requesting children for each node.
     * For a flat tree, only the root call returns items.
     * @param element The parent element, or undefined for root
     * @returns A promise resolving to an array of AppCommandTreeItem children
     */
    getChildren(element?: AppCommandTreeItem): Thenable<AppCommandTreeItem[]> {
        if (!element) {
            // Only show each command as a tree item (no Run All/Stop All)
            const items: AppCommandTreeItem[] = this.commands.map(cmd => {
                return new AppCommandTreeItem(cmd, this.getStateManager()?.getButtonState(cmd.code));
            });
            return Promise.resolve(items);
        }
        return Promise.resolve([]);
    }
}

/**
 * Registers the AppRunner TreeView and related commands with VS Code.
 * @param context The extension context for registering disposables.
 */
export function registerAppRunnerTreeView(context: vscode.ExtensionContext) {
    const logger = getLogger();
    logger.info('Registering AppRunner TreeView and commands');
    
    const provider = new AppRunnerTreeDataProvider();
    const treeView = vscode.window.createTreeView('appRunnerTreeView', { treeDataProvider: provider });
    context.subscriptions.push(treeView);
    logger.debug('AppRunner TreeView created and registered');

    // Pause background polling while the App Runner view is hidden and resume it when
    // shown, so a collapsed/backgrounded view does not poll process state every 2s.
    // The state manager is created lazily during the provider's async refresh(), so it
    // may not exist yet; resolve it lazily and no-op gracefully when null.
    context.subscriptions.push(treeView.onDidChangeVisibility((e) => {
        logger.debug('AppRunner TreeView visibility changed', { visible: e.visible });
        provider.getStateManager()?.setPollingEnabled(e.visible);
    }));
    // Initialize from the current visibility. If the manager has not been created yet
    // this is a no-op; the first poll cycle may run once before the visibility listener
    // pauses it, which is acceptable (no elaborate synchronization needed).
    if (!treeView.visible) {
        provider.getStateManager()?.setPollingEnabled(false);
    }

    // Dispose the CommandStateManager on deactivation. The manager is created lazily
    // inside refresh(), so resolve it at dispose time rather than capturing it now.
    context.subscriptions.push({
        dispose: () => {
            provider.getStateManager()?.dispose();
            // Clear the module global so a subsequent registerAppRunnerTreeView in the
            // same host creates a fresh manager rather than reviving a disposed one.
            globalCommandStateManager = undefined;
        }
    });

    // Set up callback for immediate tree view updates when locks are acquired
    setOnLockAcquiredCallback(async () => {
        logger.debug('Lock acquired callback triggered');
        await provider.refresh();
        await new Promise(resolve => setTimeout(resolve, 500));
    });

    // Refresh on debug session start/stop to update button states
    context.subscriptions.push(vscode.debug.onDidStartDebugSession((session) => {
        logger.debug('Debug session started, refreshing tree view', { sessionType: session.type, sessionName: session.name });
        
        // If this is an rdbg session, register it with the state manager
        if (session.type === 'rdbg') {
            // Extract command code from session name: "Attach to rdbg (commandCode)"
            const match = session.name.match(/Attach to rdbg \(([^)]+)\)/);
            if (match && match[1]) {
                const commandCode = match[1];
                const stateManager = provider.getStateManager();
                if (stateManager) {
                    stateManager.registerDebugSession(commandCode, session);
                    logger.debug('Registered debug session with state manager', { commandCode, sessionId: session.id });
                }
            }
        }

        // Fire-and-forget: event-handler UI refresh; must not block VS Code's event dispatch.
        void provider.refresh();
    }));
    context.subscriptions.push(vscode.debug.onDidTerminateDebugSession((session) => {
        logger.debug('Debug session terminated, refreshing tree view', { sessionType: session.type, sessionName: session.name });
        
        // If this is an rdbg session, unregister it from the state manager
        if (session.type === 'rdbg') {
            const stateManager = provider.getStateManager();
            if (stateManager) {
                stateManager.unregisterDebugSession(session);
                logger.debug('Unregistered debug session from state manager', { sessionId: session.id });
            }
        }

        // Fire-and-forget: event-handler UI refresh; must not block VS Code's event dispatch.
        void provider.refresh();
    }));

    context.subscriptions.push(vscode.commands.registerCommand('appRunner.refresh', async () => {
        logger.info('Refresh command executed');
        // Always refresh - loadAppConfig() returns default commands if file doesn't exist
        await provider.refresh();
    }));
    
    // Register the menu command
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.showMenu', async () => {
        type MenuItem = vscode.QuickPickItem & { action: 'refresh' | 'openSettings' };
        const quickPickItems: MenuItem[] = [
            {
                action: 'refresh',
                label: "$(refresh) Refresh Commands",
                description: "Reload commands from app_commands.jsonc file",
                detail: "Loads default commands if .vscode/app_commands.jsonc doesn't exist"
            },
            {
                action: 'openSettings',
                label: "$(settings-gear) Open Settings",
                description: "Open app_commands.jsonc configuration file",
                detail: "Creates file with defaults if it doesn't exist"
            }
        ];

        const selected = await vscode.window.showQuickPick(quickPickItems, {
            placeHolder: "Choose an action",
            matchOnDescription: true,
            matchOnDetail: true
        });

        if (!selected) {
            return;
        }

        switch (selected.action) {
            case 'refresh':
                await vscode.commands.executeCommand('appRunner.refresh');
                break;
            case 'openSettings':
                await vscode.commands.executeCommand('appRunner.openSettings');
                break;
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.runAll', async () => {
        const config = loadAppConfig();
        const runPromises: Promise<void>[] = [];
        for (const cmd of config.commands) {
            if (!ProcessTracker.isRunning(cmd.code)) {
                runPromises.push(runCommand(cmd));
            }
        }
        await Promise.all(runPromises);
        await provider.refresh();
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.stopAll', async () => {
        await stopAllCommands();
        await provider.refresh();
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.run', async (item: AppCommandTreeItem) => {
        if (item.cmd) {
            await runCommand(item.cmd);
            await provider.refresh();
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.runAndDebug', async (item: AppCommandTreeItem) => {
        if (item.cmd) {
            await runAndDebugCommand(item.cmd);
            await provider.refresh();
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.stop', async (item: AppCommandTreeItem) => {
        if (item.cmd) {
            await stopCommand(item.cmd);
            await provider.refresh();
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.debug', async (item: AppCommandTreeItem) => {
        if (item.cmd) {
            await debugCommand(item.cmd);
            await provider.refresh();
        }
    }));
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.showOutput', async (item: AppCommandTreeItem) => {
        if (item.cmd) {
            const outputChannel = ProcessTracker.getOutputChannel(item.cmd.code);
            if (outputChannel) {
                outputChannel.show(true);
            }
        }
    }));
    
    // Register the settings command
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.openSettings', async () => {
        const workspaceFolders = vscode.workspace.workspaceFolders;
        if (!workspaceFolders || workspaceFolders.length === 0) {
            vscode.window.showErrorMessage('No workspace folder found.');
            return;
        }
        
        const appCommandsPath = vscode.Uri.joinPath(workspaceFolders[0].uri, '.vscode', 'app_commands.jsonc');
        
        try {
            // Check if the file exists
            if (appCommandsFileExists()) {
                // File exists, open it
                const doc = await vscode.workspace.openTextDocument(appCommandsPath);
                await vscode.window.showTextDocument(doc);
            } else {
                // File doesn't exist, create it directly with default content
                const defaultConfig = getDefaultAppConfig();
                
                // Create JSONC content with helpful comments using standard comment syntax
                const commentHeader = `{
  // This is the App Runner configuration file for VS Code Ruby & Rails Toolkit
  // After making changes to this file, use the Menu > Refresh Commands option to reload
  
  // Command Configuration Options:
  // - code: unique identifier for the command
  // - description: display name shown in the App Runner panel
  // - command: the actual shell command to execute
  // - commandType: 'ruby' for Ruby processes (enables debugging) or 'shell' for other commands
`;
                
                // Remove the opening brace from the JSON and add our commented version
                const configJson = JSON.stringify(defaultConfig, null, 2);
                const configWithoutOpeningBrace = configJson.substring(1);
                const defaultContent = commentHeader + configWithoutOpeningBrace;
                
                try {
                    // Create .vscode directory if it doesn't exist
                    const vscodeDir = vscode.Uri.joinPath(workspaceFolders[0].uri, '.vscode');
                    try {
                        await vscode.workspace.fs.stat(vscodeDir);
                    } catch {
                        // Directory doesn't exist, create it
                        await vscode.workspace.fs.createDirectory(vscodeDir);
                    }
                    
                    // Write the content directly to the file
                    const encoder = new TextEncoder();
                    await vscode.workspace.fs.writeFile(appCommandsPath, encoder.encode(defaultContent));
                    
                    // Open the saved file
                    const savedDoc = await vscode.workspace.openTextDocument(appCommandsPath);
                    await vscode.window.showTextDocument(savedDoc);
                    
                    vscode.window.showInformationMessage('App commands configuration created with default settings!');
                } catch (saveError) {
                    vscode.window.showErrorMessage(`Failed to create app commands configuration: ${String(saveError)}`);
                }
            }
        } catch (error) {
            vscode.window.showErrorMessage(`Failed to open app commands settings: ${String(error)}`);
        }
    }));
    
    // Register the QuickPick dropdown command
    context.subscriptions.push(vscode.commands.registerCommand('appRunner.showQuickPick', async (item: AppCommandTreeItem) => {
        if (!item.cmd) {
            return;
        }
        
        const cmd = item.cmd;
        type QuickAction = 'run' | 'runAndDebug' | 'debug' | 'stop' | 'showOutput';
        const actions: Array<vscode.QuickPickItem & { action: QuickAction }> = [];

        // Get the exact same state used for button display from the provider
        const state = provider.state(cmd.code);

        // Check if process is from different workspace
        const currentWorkspace = workspaceHash();
        const differentWorkspace = isDifferentWorkspace(state, currentWorkspace);

        // Item availability mirrors the historical state conditions below rather than being
        // derived from computeCapabilities(): a crashed (non-running) command still offers
        // Run / Run & Debug here, but its capability set is canShowOutputCrashed (no canRun),
        // so a capability-derived menu would drop those actions. See task-15-report.md.
        if (!state.exists) {
            // When not running: only Run and Show Output (if available)
            actions.push({
                action: 'run',
                label: "$(run) Run",
                description: "Start the command",
                detail: cmd.command
            });

            // Add Run & Debug option for Ruby commands only
            if (cmd.commandType === 'ruby') {
                actions.push({
                    action: 'runAndDebug',
                    label: "$(debug-start) Run & Debug",
                    description: "Start the command and wait for debugger",
                    detail: cmd.command
                });
            }
        } else if (state.exists && !state.debugActive) {
            // When running but not debugging: Stop, Debug (for Ruby), Show Output
            actions.push({
                action: 'stop',
                label: "$(debug-stop) Stop",
                description: "Stop the running command",
                detail: cmd.command
            });

            // Only include Debug for Ruby commands, not shell commands
            // Disable debug for processes from different workspaces
            if (cmd.commandType === 'ruby' && !differentWorkspace) {
                actions.push({
                    action: 'debug',
                    label: "$(debug) Debug",
                    description: "Attach debugger to running command",
                    detail: cmd.command
                });
            }
        } else if (state.exists && state.debugActive) {
            // When running and debugging: only Stop and Show Output (no Debug button)
            actions.push({
                action: 'stop',
                label: "$(debug-stop) Stop",
                description: "Stop the running command",
                detail: cmd.command
            });
        }

        // Show Output if available (regardless of running state)
        if (state.hasOutputChannel) {
            actions.push({
                action: 'showOutput',
                label: "$(terminal-view-icon) Show Output",
                description: "Open the output channel",
                detail: "View command output"
            });
        }

        // Show the quick pick menu
        const selectedAction = await vscode.window.showQuickPick(actions, {
            placeHolder: `Choose action for ${cmd.description}`,
            matchOnDescription: true,
            matchOnDetail: true
        });

        if (!selectedAction) {
            return;
        }

        // Execute the selected action via explicit dispatch (no order-dependent label matching)
        switch (selectedAction.action) {
            case 'run':
                await runCommand(cmd);
                await provider.refresh();
                break;
            case 'runAndDebug':
                await runAndDebugCommand(cmd);
                await provider.refresh();
                break;
            case 'debug':
                await debugCommand(cmd);
                await provider.refresh();
                break;
            case 'stop':
                await stopCommand(cmd);
                await provider.refresh();
                break;
            case 'showOutput': {
                const outputChannel = ProcessTracker.getOutputChannel(cmd.code);
                if (outputChannel) {
                    outputChannel.show(true);
                }
                break;
            }
        }
    }));
}
