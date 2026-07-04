# RDBG Socket Directory Configuration

This extension now supports configuring whether to use a custom RDBG socket directory for debugging sessions.

## Configuration Setting

**Setting**: `rubyToolkit.useCustomRdbgSocketDirectory`
- **Type**: Boolean
- **Default**: `true`
- **Description**: Use a custom RDBG socket directory (a per-user directory in the system temp folder) for debugging sessions. When disabled, uses the default rdbg socket location.

## Socket Directory Path

The custom directory is a per-user directory computed at runtime using the formula:

```
<os-tmpdir>/rdbg-socks-<username>
```

where `<os-tmpdir>` is the operating system's temp directory (`os.tmpdir()`) and `<username>` is the current user's account name (`os.userInfo().username`).

The username suffix is important for portability:
- On macOS, `os.tmpdir()` already resolves to a per-user location, so collisions are unlikely.
- On Linux, `/tmp` is shared across all accounts; without the username suffix the first user to create the directory would own it and other users would hit `EACCES`. The suffix gives each user their own directory.
- `os.tmpdir()` is used (rather than a hardcoded `/tmp`) so the computed path is valid across platforms.

> **Platform requirement:** The custom-socket-directory mechanism prepends the environment variable using POSIX shell syntax (`RUBY_DEBUG_SOCK_DIR=<dir> rdbg ...`). This syntax only works in a POSIX shell, so this feature is supported on macOS and Linux (and on Windows via WSL). It does not work in Windows `cmd.exe` or PowerShell, where inline `NAME=value command` prefixes are not valid; leave the setting disabled when running the extension against a native Windows shell.

## How it Works

When this setting is **enabled** (default):
- The extension sets the `RUBY_DEBUG_SOCK_DIR=<os-tmpdir>/rdbg-socks-<username>` environment variable when launching rdbg commands
- This creates a per-user, centralized location for all debugging socket files
- Enables better socket management and cleanup

When this setting is **disabled**:
- The extension does not set the `RUBY_DEBUG_SOCK_DIR` environment variable
- rdbg uses its default socket location (typically in /tmp with random names)
- Socket cleanup is handled by rdbg itself

## Usage

1. Open VS Code Settings (Cmd/Ctrl + ,)
2. Search for "rdbg socket"
3. Toggle the "Use Custom Rdbg Socket Directory" setting

## Technical Details

The setting affects the following debugging commands:
- RSpec debugging (`rspec-runner.debugRubySpec`)
- App command debugging (`appRunner.debug`)
- Any rdbg session launched through the extension

## Files Modified

- `package.json` - Added the configuration setting
- `src/rdbgSockets.ts` - Added `getRdbgSocketDirEnvPrefix()` helper function
- `src/appCommand.ts` - Updated `buildRdbgCommand()` to use the setting
- `src/rspecRunner.ts` - Updated rdbg command construction to use the setting
- Tests updated to cover the new functionality
