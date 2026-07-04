import * as vscode from 'vscode';

/**
 * Installs fallback shims for VS Code API surface that may be missing in the
 * test extension host. Each shim is installed idempotently: it is only applied
 * when the real API is absent, and calling this repeatedly is safe.
 *
 * This replaces the copy-pasted `if (!vscode.X) { ... }` blocks that previously
 * lived in extension.test.ts, featuresTreeView.test.ts, and appRunner.test.ts.
 */
export function ensureVscodeShims(): void {
    if (!vscode.EventEmitter) {
        (vscode as any).EventEmitter = class MockEventEmitter<T> {
            private listeners: Array<(e: T) => void> = [];

            get event() {
                return (listener: (e: T) => void) => {
                    this.listeners.push(listener);
                    return { dispose: () => {} };
                };
            }

            fire(data: T): void {
                this.listeners.forEach(listener => listener(data));
            }

            dispose(): void {
                this.listeners = [];
            }
        };
    }

    if (!vscode.TreeItemCheckboxState) {
        (vscode as any).TreeItemCheckboxState = { Checked: 1, Unchecked: 0 };
    }

    if (!vscode.TreeItemCollapsibleState) {
        (vscode as any).TreeItemCollapsibleState = { None: 0, Collapsed: 1, Expanded: 2 };
    }

    if (!vscode.TreeItem) {
        (vscode as any).TreeItem = class {
            constructor(label: string, collapsibleState?: any) {
                (this as any).label = label;
                (this as any).collapsibleState = collapsibleState;
            }
        };
    }

    if (!vscode.ThemeIcon) {
        (vscode as any).ThemeIcon = class {
            constructor(id: string, color?: any) {
                (this as any).id = id;
                (this as any).color = color;
            }
        };
    }

    if (!vscode.ThemeColor) {
        (vscode as any).ThemeColor = class {
            constructor(id: string) {
                (this as any).id = id;
            }
        };
    }
}
