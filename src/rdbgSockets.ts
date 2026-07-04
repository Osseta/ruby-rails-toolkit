import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { listRdbgSocks, unlinkSocket, extractPidFromRdbgSocketPath } from './utils';
import { RdbgSocketPath } from './types';
import { FsHelper } from './fsHelper';

/**
 * Computes the per-user rdbg socket directory.
 *
 * The directory lives under the system temp folder with a username suffix, e.g.
 * `<os-tmpdir>/rdbg-socks-<username>`. On macOS `os.tmpdir()` is already per-user,
 * but on Linux `/tmp` is shared across accounts, so the username suffix is what
 * prevents multi-user permission (EACCES) collisions. Using `os.tmpdir()` also
 * makes the path valid on Windows, where `/tmp` does not exist.
 * @returns The absolute path to this user's rdbg socket directory
 */
export function getRdbgSockDir(): string {
    return path.join(os.tmpdir(), 'rdbg-socks-' + os.userInfo().username);
}

/**
 * Gets the RDBG socket directory environment variable prefix based on user settings.
 * @returns The environment variable prefix string if the setting is enabled, empty string otherwise
 */
export function getRdbgSocketDirEnvPrefix(): string {
    const config = vscode.workspace.getConfiguration('rubyToolkit');
    const useCustomSocketDir = config.get('useCustomRdbgSocketDirectory', true);

    if (useCustomSocketDir) {
        return `RUBY_DEBUG_SOCK_DIR=${getRdbgSockDir()} `;
    }

    return '';
}

/**
 * Ensures the rdbg socket directory exists.
 * Creates the directory if it doesn't exist.
 */
export function ensureRdbgSocketDirectory(): void {
    const sockDir = getRdbgSockDir();
    if (!FsHelper.existsSync(sockDir)) {
        FsHelper.mkdirSync(sockDir, { recursive: true });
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
            const socksResult = await listRdbgSocks(getRdbgSocketDirEnvPrefix());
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
