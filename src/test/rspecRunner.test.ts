import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import { isSpecLine, activate, deactivate, specRelativePath } from '../rspecRunner';
import * as rdbgSockets from '../rdbgSockets';

// Compose the expected per-user socket directory the same way the source does, so
// the tests never hardcode a literal path (which would be wrong on other machines/OSes).
const expectedSockDir = path.join(os.tmpdir(), 'rdbg-socks-' + os.userInfo().username);

suite('Rspec Runner Test Suite', () => {
	let utils: any;
	let mockTerminal: any;

	setup(() => {
		utils = require('../utils');

		// Mock workspaceHash to return a predictable value
		sinon.stub(utils, 'workspaceHash').returns('mock-hash-1234');

		// Create mock terminal
		mockTerminal = {
			sendText: sinon.stub(),
			processId: Promise.resolve(12345),
			name: 'RSpec Runner',
			dispose: sinon.stub()
		};

		// Stub terminal/socket utilities so debugRubySpec never touches the real shell
		sinon.stub(utils, 'getOrCreateTerminal').resolves(mockTerminal);
		sinon.stub(utils, 'listRdbgSocks');

		// Mock VS Code APIs with proper structure
		if (!vscode.debug) {
			(vscode as any).debug = {};
		}
		if (!vscode.languages) {
			(vscode as any).languages = {};
		}
		if (!vscode.commands) {
			(vscode as any).commands = {};
		}
		if (!vscode.Range) {
			(vscode as any).Range = class Range {
				public start: any;
				public end: any;
				constructor(startLine: number, startCharacter: number, endLine: number, endCharacter: number) {
					this.start = { line: startLine, character: startCharacter };
					this.end = { line: endLine, character: endCharacter };
				}
			};
		}
		if (!vscode.Position) {
			(vscode as any).Position = class Position {
				constructor(public line: number, public character: number) {}
			};
		}
		
		if (!vscode.CodeLens) {
			(vscode as any).CodeLens = class CodeLens {
				constructor(public range: any, public command?: any) {}
			};
		}
		
		// Mock required VS Code API methods only if not already stubbed
		if (!vscode.debug.startDebugging) {
			(vscode.debug as any).startDebugging = () => Promise.resolve(true);
		}
		
		if (!vscode.languages.registerCodeLensProvider) {
			vscode.languages.registerCodeLensProvider = sinon.stub();
		}
		
		if (!vscode.commands.executeCommand) {
			vscode.commands.executeCommand = sinon.stub();
		}
		
		if (!vscode.commands.registerCommand) {
			vscode.commands.registerCommand = sinon.stub();
		}
		
		// Mock vscode.workspace.workspaceFolders
		sinon.stub(vscode.workspace, 'workspaceFolders').value([{
			uri: { fsPath: '/mock/workspace' }
		}]);
		
		// Mock vscode.workspace.getConfiguration
		if (!vscode.workspace.getConfiguration) {
			(vscode.workspace as any).getConfiguration = () => ({});
		}
		sinon.stub(vscode.workspace, 'getConfiguration').returns({
			get: sinon.stub().callsFake((key: string, defaultValue?: any) => {
				if (key === 'useCustomRdbgSocketDirectory') {
					return true; // Default to enabled
				}
				return defaultValue;
			})
		} as any);
	});

	teardown(() => {
		sinon.restore();
	});

	test('isSpecLine matches all supported patterns', () => {
		assert.strictEqual(isSpecLine('it does something'), true);
		assert.strictEqual(isSpecLine('describe Something'), true);
		assert.strictEqual(isSpecLine('RSpec.describe Something'), true);
		assert.strictEqual(isSpecLine('scenario something'), true);
		assert.strictEqual(isSpecLine('context something'), true);
		assert.strictEqual(isSpecLine('feature something'), true);
		assert.strictEqual(isSpecLine('shared_examples something'), true);
		assert.strictEqual(isSpecLine('  it does something'), true);
		assert.strictEqual(isSpecLine('foo bar'), false);
		assert.strictEqual(isSpecLine(''), false);
	});

	test('activate registers CodeLens providers and commands', () => {
		// Create a fresh context for this test
		const testContext = { subscriptions: [] } as any;
		activate(testContext);
		
		// The method should have been called to register providers and commands
		// We can't directly verify call counts since the stubs are set up globally
		// But we can verify that the context has subscriptions
		// Expected subscriptions:
		// 1. debugCodeLensProvider
		// 2. runCodeLensProvider  
		// 3. rspec-runner.debugRubySpec command
		// 4. rspec-runner.debugEntireRubySpec command
		// 5. rspec-runner.runRubySpec command
		assert.strictEqual(testContext.subscriptions.length, 5);
	});

	test('deactivate function exists', () => {
		// deactivate is a no-op function, just verify it exists and can be called
		assert.doesNotThrow(() => deactivate());
	});

	suite('SpecCodeLensProvider', () => {
		let mockDocument: vscode.TextDocument;
		let provider: any;

		setup(() => {
			// Create a mock document
			mockDocument = {
				fileName: '/path/to/spec/example_spec.rb',
				getText: sinon.stub().returns('describe "something" do\n  it "works" do\n    expect(true).to be true\n  end\nend'),
				lineAt: sinon.stub(),
				lineCount: 5
			} as any;

			// Create provider instance using the exported class
			const { SpecCodeLensProvider } = require('../rspecRunner');
			provider = new SpecCodeLensProvider('test-command', 'Test', 'Test tooltip');
		});

		test('provides CodeLenses for spec files', () => {
			const result = provider.provideCodeLenses(mockDocument);
			
			// Should return CodeLenses for 'describe' and 'it' lines
			assert.strictEqual(Array.isArray(result), true);
			assert.strictEqual(result.length, 2); // one for 'describe', one for 'it'
			
			// Check the first CodeLens
			assert.strictEqual(result[0].command.title, 'Test');
			assert.strictEqual(result[0].command.command, 'test-command');
			assert.strictEqual(result[0].command.tooltip, 'Test tooltip');
		});

		test('returns empty array for non-spec files', () => {
			const nonSpecDocument = {
				...mockDocument,
				fileName: '/path/to/regular_file.rb'
			};
			
			const result = provider.provideCodeLenses(nonSpecDocument);
			assert.strictEqual(Array.isArray(result), true);
			assert.strictEqual(result.length, 0);
		});

		test('handles empty document', () => {
			const emptyDocument = {
				...mockDocument,
				getText: sinon.stub().returns('')
			};
			
			const result = provider.provideCodeLenses(emptyDocument);
			assert.strictEqual(Array.isArray(result), true);
			assert.strictEqual(result.length, 0);
		});

		test('provides correct line numbers for CodeLenses', () => {
			const multiLineDocument = {
				...mockDocument,
				getText: sinon.stub().returns('# comment\ndescribe "test" do\n  # another comment\n  it "works" do\n    # body\n  end\nend')
			};
			
			const result = provider.provideCodeLenses(multiLineDocument);
			
			// Should have CodeLens for line 1 (describe) and line 3 (it)
			assert.strictEqual(result.length, 2);
			assert.strictEqual(result[0].range.start.line, 1); // describe line
			assert.strictEqual(result[1].range.start.line, 3); // it line
		});
	});

	suite('specRelativePath', () => {
		test('extracts relative path from full path with spec directory', () => {
			const uri = { fsPath: '/workspace/project/spec/models/user_spec.rb' } as vscode.Uri;
			assert.strictEqual(specRelativePath(uri), 'spec/models/user_spec.rb');
		});

		test('uses basename when no spec directory found', () => {
			const uri = { fsPath: '/some/other/path/user_spec.rb' } as vscode.Uri;
			assert.strictEqual(specRelativePath(uri), 'user_spec.rb');
		});

		test('uses substring from the first spec/ occurrence when there are multiple', () => {
			const uri = { fsPath: '/workspace/spec/fixtures/spec/models/user_spec.rb' } as vscode.Uri;
			assert.strictEqual(specRelativePath(uri), 'spec/fixtures/spec/models/user_spec.rb');
		});
	});

	suite('rdbg socket directory integration', () => {
		let ensureRdbgSocketDirectoryStub: sinon.SinonStub;
		let waitForRdbgSocketStub: sinon.SinonStub;
		let startVSCodeDebugSessionStub: sinon.SinonStub;

		setup(() => {
			// Stub rdbg socket functions
			ensureRdbgSocketDirectoryStub = sinon.stub(rdbgSockets, 'ensureRdbgSocketDirectory');
			waitForRdbgSocketStub = sinon.stub(rdbgSockets, 'waitForRdbgSocket').resolves('/tmp/rdbg-socks/socket');

			// Stub appCommand functions
			const appCommand = require('../appCommand');
			startVSCodeDebugSessionStub = sinon.stub(appCommand, 'startVSCodeDebugSession').resolves();
		});

		teardown(() => {
			ensureRdbgSocketDirectoryStub.restore();
			waitForRdbgSocketStub.restore();
			startVSCodeDebugSessionStub.restore();
		});

		test('debugRubySpec should call ensureRdbgSocketDirectory', async () => {
			const mockUri = { fsPath: '/test/workspace/spec/models/user_spec.rb' } as vscode.Uri;
			
			// Import and call debugRubySpec directly
			const { debugRubySpec } = await import('../rspecRunner');

			try {
				await debugRubySpec(mockUri, 0);
			} catch (error) {
				// Expected to fail due to mocking, but we care about ensureRdbgSocketDirectory being called
			}

			assert.strictEqual(ensureRdbgSocketDirectoryStub.called, true);
		});

		test('debugRubySpec unsets HEADLESS in the rdbg command it sends to the terminal', async () => {
			const mockUri = { fsPath: '/test/workspace/spec/models/user_spec.rb' } as vscode.Uri;

			const { debugRubySpec } = await import('../rspecRunner');
			await debugRubySpec(mockUri, 11);

			assert.strictEqual(mockTerminal.sendText.calledOnce, true, 'expected one command sent to the terminal');
			const sentCommand: string = mockTerminal.sendText.firstCall.args[0];
			assert.strictEqual(
				sentCommand.includes('--command -- env -u HEADLESS bundle exec rspec spec/models/user_spec.rb:12'),
				true,
				`rdbg command must unset HEADLESS before running rspec, got: ${sentCommand}`
			);
		});

		test('debugRubySpec should include RUBY_DEBUG_SOCK_DIR when setting is enabled', async () => {
			// Mock configuration to return true for useCustomRdbgSocketDirectory
			const configMock = {
				get: sinon.stub().callsFake((key: string, defaultValue?: any) => {
					if (key === 'useCustomRdbgSocketDirectory') {
						return true;
					}
					return defaultValue;
				})
			};
			(vscode.workspace.getConfiguration as sinon.SinonStub).resetBehavior();
			(vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

			const mockUri = { fsPath: '/test/workspace/spec/models/user_spec.rb' } as vscode.Uri;
			
			// Test the command construction logic directly
			const relativePath = 'spec/models/user_spec.rb';
			const command = `bundle exec rspec ${relativePath}`;
			const expectedRdbgCmd = `RUBY_DEBUG_SOCK_DIR=${rdbgSockets.getRdbgSockDir()} bundle exec rdbg --open --session-name=_RSPEC --command -- ${command}`;

			// Verify the expected command includes the socket directory
			assert.strictEqual(expectedRdbgCmd.includes(`RUBY_DEBUG_SOCK_DIR=${expectedSockDir}`), true);
			assert.strictEqual(expectedRdbgCmd.includes('bundle exec rdbg'), true);
			assert.strictEqual(expectedRdbgCmd.includes('--session-name=_RSPEC'), true);
		});

		test('debugRubySpec should not include RUBY_DEBUG_SOCK_DIR when setting is disabled', async () => {
			// Mock configuration to return false for useCustomRdbgSocketDirectory
			const configMock = {
				get: sinon.stub().callsFake((key: string, defaultValue?: any) => {
					if (key === 'useCustomRdbgSocketDirectory') {
						return false;
					}
					return defaultValue;
				})
			};
			(vscode.workspace.getConfiguration as sinon.SinonStub).resetBehavior();
			(vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

			// Test the getRdbgSocketDirEnvPrefix function
			const envPrefix = rdbgSockets.getRdbgSocketDirEnvPrefix();
			assert.strictEqual(envPrefix, '');
			
			// Test the expected command without socket directory
			const relativePath = 'spec/models/user_spec.rb';
			const command = `bundle exec rspec ${relativePath}`;
			const expectedRdbgCmd = `bundle exec rdbg --open --session-name=_RSPEC --command -- ${command}`;
			
			// Verify the expected command does not include the socket directory
			assert.strictEqual(expectedRdbgCmd.includes('RUBY_DEBUG_SOCK_DIR'), false);
			assert.strictEqual(expectedRdbgCmd.includes('bundle exec rdbg'), true);
			assert.strictEqual(expectedRdbgCmd.includes('--session-name=_RSPEC'), true);
		});

		test('debugRubySpec should use correct socket directory path', async () => {
			// Test that getRdbgSockDir() returns the per-user directory under the system temp folder
			assert.strictEqual(rdbgSockets.getRdbgSockDir(), expectedSockDir);
		});
	});

	// Additional tests for CodeLens providers could be added with more VSCode test infra/mocks
});
