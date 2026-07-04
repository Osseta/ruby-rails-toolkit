# Change Log

## V2.2.0
- Fix: debugging an RSpec test now unsets HEADLESS (matching App Runner commands), so feature specs run with a visible browser
- Fix: an incomplete or malformed `app_commands.jsonc` no longer crashes the extension — the config is validated with sensible defaults and parse errors show a single notification
- Fix: rdbg socket discovery now looks in the configured socket directory, so attaching the debugger works reliably with the custom socket directory setting
- Fix: newly added commands appear after "Refresh Commands" without reloading the window
- Fix: the RSpec Runner terminal is no longer reused after being closed, and new terminals open directly in the workspace folder (removes a 3-second delay)
- Change: the custom rdbg socket directory is now per-user in the system temp folder (was the shared `/tmp/rdbg-socks`), fixing permission collisions on multi-user machines
- Performance: process-state polling pauses while the App Runner view is hidden
- Internal: full toolchain modernisation (TypeScript 6, ESLint 10, sinon 22), stricter typed linting, CI via GitHub Actions, large-scale dead-code removal and refactoring

## V2.1.0
- Use (optional) custom rdbg socket directory
- Detect stale rdbg sockets and remove

## V2.0.0
- Add "features" capability. Easily toggle environment variables to change how you commands run

## V1.2.0
- Improved status updates for commands.

## v1.1.0
- Add debugging ruby commands from launch
- Add setting button to edit commands configuration file

## v1.0.0
- Run and stop application specific processes
- Debug running application processes
- Run and debug rspec tests