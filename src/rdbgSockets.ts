import * as vscode from 'vscode';
import { listRdbgSocks, unlinkSocket, extractPidFromRdbgSocketPath } from './utils';
import { RdbgSocketPath } from './types';
import { FsHelper } from './fsHelper';

export const RDBG_SOCK_DIR = '/tmp/rdbg-socks';

/**
 * Gets the RDBG socket directory environment variable prefix based on user settings.
 * @returns The environment variable prefix string if the setting is enabled, empty string otherwise
 */
export function getRdbgSocketDirEnvPrefix(): string {
    const config = vscode.workspace.getConfiguration('rubyToolkit');
    const useCustomSocketDir = config.get('useCustomRdbgSocketDirectory', true);
    
    if (useCustomSocketDir) {
        return `RUBY_DEBUG_SOCK_DIR=${RDBG_SOCK_DIR} `;
    }
    
    return '';
}

/**
 * Ensures the rdbg socket directory exists.
 * Creates the directory if it doesn't exist.
 */
export function ensureRdbgSocketDirectory(): void {
    if (!FsHelper.existsSync(RDBG_SOCK_DIR)) {
        FsHelper.mkdirSync(RDBG_SOCK_DIR, { recursive: true });
    }
}

/**
 * Checks if a given rdbg socket is stale (not used by any process) and deletes it if so.
 * @param socket The socket file path
 * @returns true if the socket is in use (not stale), false if it was deleted as stale
 */
export async function checkAndCleanRdbgSocket(socket: RdbgSocketPath): Promise<boolean> {
    let pid: number;
    try {
        if (socket === null) {
            throw new Error('Socket path is null');
        }
        pid = extractPidFromRdbgSocketPath(socket);
    } catch {
        // If PID cannot be extracted, treat as stale and delete
        await unlinkSocket(socket);
        return false;
    }
    // Check if the process with this PID is running
    try {
        process.kill(pid, 0); // Does not actually kill, just checks if process exists
        return true;
    } catch {
        // Process does not exist, so socket is stale
        await unlinkSocket(socket);
        return false;
    }
}

/**
 * Helper function to wait for an rdbg socket to appear and return it.
 * @param sessionName The session name to look for in the socket list
 * @param maxRetries Maximum number of retry attempts (default: 10)
 * @param retryInterval Interval between retries in milliseconds (default: 500)
 * @returns The socket file path
 * @throws Error if socket is not found after all retries
 */
export async function waitForRdbgSocket(sessionName: string, maxRetries: number = 10, retryInterval: number = 500): Promise<string> {
    let socketFile: string | undefined;
    let lastSocksResult: { stdout: string } | undefined;

    for (let attempt = 0; attempt < maxRetries; attempt++) {
        try {
            const socksResult = await listRdbgSocks();
            lastSocksResult = socksResult;
            const lines = socksResult.stdout.split('\n').filter(Boolean);
            socketFile = lines.find((line: string) => line.includes(`-${sessionName}`));

            if (socketFile) {
              if (await checkAndCleanRdbgSocket(socketFile)) {
                return socketFile;
              }
            }

            // Wait before the next attempt (except on the last attempt)
            if (attempt < maxRetries - 1) {
                await new Promise(resolve => setTimeout(resolve, retryInterval));
            }
        } catch (error) {
            // If this is the last attempt, let the error propagate
            if (attempt === maxRetries - 1) {
                throw new Error(`Failed to find rdbg socket for ${sessionName} session after ${maxRetries} attempts\nLast error: ${String(error)}\nAvailable sockets:\n${lastSocksResult?.stdout || 'Unable to list sockets'}`);
            }
            // Otherwise, wait and try again
            await new Promise(resolve => setTimeout(resolve, retryInterval));
        }
    }

    throw new Error(`No rdbg socket found for ${sessionName} session\nAvailable sockets:\n${lastSocksResult?.stdout || 'Unable to list sockets'}`);
}