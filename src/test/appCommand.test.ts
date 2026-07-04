import * as assert from 'assert';
import * as sinon from 'sinon';
import * as fs from 'fs';
import * as path from 'path';
import * as vscode from 'vscode';
import * as JSON5 from 'json5';
import { loadAppConfig, getDefaultAppConfig, appCommandsFileExists, saveAppConfig, normalizeAppConfig, resetParseErrorNotificationState } from '../appCommand';
import { AppConfig } from '../types';

suite('AppCommand Tests', () => {
    let sandbox: sinon.SinonSandbox;
    let mockWorkspaceFolder: any;

    setup(() => {
        sandbox = sinon.createSandbox();
        
        // Mock vscode workspace
        mockWorkspaceFolder = {
            uri: { fsPath: '/test/workspace' }
        };
        
        sandbox.stub(vscode.workspace, 'workspaceFolders').value([mockWorkspaceFolder]);
    });

    teardown(() => {
        sandbox.restore();
    });

    suite('loadAppConfig', () => {
        test('should return default config when file does not exist', () => {
            sandbox.stub(fs, 'existsSync').returns(false);

            const config = loadAppConfig();
            const defaultConfig = getDefaultAppConfig();

            assert.deepStrictEqual(config, defaultConfig);
        });

        test('should parse valid JSON file', () => {
            const testConfig: AppConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ]
            };

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(JSON.stringify(testConfig));

            const config = loadAppConfig();

            assert.deepStrictEqual(config, testConfig);
        });

        test('should parse JSONC file with line comments', () => {
            const testConfig: AppConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ]
            };

            const jsoncContent = `{
  // This is a comment
  "commands": [
    {
      "code": "TEST", // Command identifier
      "description": "Test Command",
      "command": "echo test", // The actual command
      "commandType": "shell"
    }
  ]
  // End of file comment
}`;

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(jsoncContent);

            const config = loadAppConfig();

            assert.deepStrictEqual(config, testConfig);
        });

        test('should parse JSONC file with block comments', () => {
            const testConfig: AppConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ]
            };

            const jsoncContent = `{
  /* This is a block comment */
  "commands": [
    {
      "code": "TEST", /* Command identifier */
      "description": "Test Command",
      "command": "echo test", /* The actual command */
      "commandType": "shell"
    }
  ]
  /* End of file comment */
}`;

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(jsoncContent);

            const config = loadAppConfig();

            assert.deepStrictEqual(config, testConfig);
        });

        test('should parse JSONC file with trailing commas', () => {
            const testConfig: AppConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ]
            };

            const jsoncContent = `{
  "commands": [
    {
      "code": "TEST",
      "description": "Test Command",
      "command": "echo test",
      "commandType": "shell",
    },
  ],
}`;

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(jsoncContent);

            const config = loadAppConfig();

            assert.deepStrictEqual(config, testConfig);
        });
    });

    suite('loadAppConfig - config validation/normalization', () => {
        let showErrorMessageStub: sinon.SinonStub;

        setup(() => {
            if (!vscode.window.showErrorMessage) {
                (vscode.window as any).showErrorMessage = () => Promise.resolve(undefined);
            }
            showErrorMessageStub = sandbox.stub(vscode.window, 'showErrorMessage').resolves(undefined);
            // Reset the module-level notification rate-limiting guard so each test starts
            // from a known state regardless of order / cross-file module state pollution.
            resetParseErrorNotificationState();
        });

        test('README example feature missing blacklist loads without throwing and normalizes blacklist to []', () => {
            // This is the features example as documented in the README, which omits
            // `blacklist` from the environment object. Loading it must not throw, and
            // the normalized config must contain an empty blacklist array so that
            // downstream consumers (featureStateManager, FeatureTreeItem) don't crash.
            const jsoncContent = `{
  "commands": [
    {
      "code": "RAILS",
      "description": "Web Server",
      "command": "bundle exec rails s",
      "commandType": "ruby"
    }
  ],
  "features": [
    {
      "code": "DEBUG",
      "name": "Debug Mode",
      "description": "Enables debugging and verbose logging",
      "environment": {
        "whitelist": ["DEBUG=true", "VERBOSE=1", "LOG_LEVEL=debug"],
      }
    }
  ]
}`;

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(jsoncContent);

            let config: AppConfig | undefined;
            assert.doesNotThrow(() => {
                config = loadAppConfig();
            });

            assert.ok(config);
            assert.ok(config!.features);
            assert.strictEqual(config!.features!.length, 1);
            assert.deepStrictEqual(config!.features![0].environment.blacklist, []);
            assert.deepStrictEqual(config!.features![0].environment.whitelist, ['DEBUG=true', 'VERBOSE=1', 'LOG_LEVEL=debug']);
        });

        test('malformed JSON returns default config and shows an error message', () => {
            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns('{ this is not valid json5 ][');

            const config = loadAppConfig();
            const defaultConfig = getDefaultAppConfig();

            assert.deepStrictEqual(config, defaultConfig);
            assert.strictEqual(showErrorMessageStub.calledOnce, true);
            assert.match(showErrorMessageStub.firstCall.args[0], /Failed to parse .vscode\/app_commands\.jsonc/);
        });

        test('repeated identical parse failures notify only once; a successful load then a failure notifies again', () => {
            const existsSyncStub = sandbox.stub(fs, 'existsSync').returns(true);
            const readFileSyncStub = sandbox.stub(fs, 'readFileSync');

            // Two consecutive loads with the SAME malformed content -> one notification.
            const malformed = '{ this is not valid json5 ][';
            readFileSyncStub.returns(malformed);
            loadAppConfig();
            loadAppConfig();
            assert.strictEqual(showErrorMessageStub.callCount, 1, 'identical parse errors should notify once');

            // A successful load resets the guard.
            const validConfig = {
                commands: [
                    { code: 'OK', description: 'Ok Command', command: 'echo ok', commandType: 'shell' }
                ]
            };
            readFileSyncStub.returns(JSON.stringify(validConfig));
            loadAppConfig();
            assert.strictEqual(showErrorMessageStub.callCount, 1, 'successful load must not notify');

            // A subsequent failure notifies again after the reset.
            readFileSyncStub.returns(malformed);
            loadAppConfig();
            assert.strictEqual(showErrorMessageStub.callCount, 2, 'failure after a successful load should notify again');

            existsSyncStub.restore();
            readFileSyncStub.restore();
        });

        test('feature missing environment entirely gets empty whitelist/blacklist', () => {
            const testConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ],
                features: [
                    {
                        code: 'NOENV',
                        name: 'No Environment'
                    }
                ]
            };

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(JSON.stringify(testConfig));

            const config = loadAppConfig();

            assert.ok(config.features);
            assert.strictEqual(config.features!.length, 1);
            assert.deepStrictEqual(config.features![0].environment, { whitelist: [], blacklist: [] });
            assert.strictEqual(config.features![0].description, '');
        });

        test('command with missing fields is filtered out', () => {
            const testConfig = {
                commands: [
                    {
                        code: 'GOOD',
                        description: 'Good Command',
                        command: 'echo good',
                        commandType: 'shell'
                    },
                    {
                        code: 'BAD',
                        description: '',
                        command: 'echo bad'
                    },
                    {
                        description: 'Missing code',
                        command: 'echo missing-code'
                    }
                ]
            };

            sandbox.stub(fs, 'existsSync').returns(true);
            sandbox.stub(fs, 'readFileSync').returns(JSON.stringify(testConfig));

            const config = loadAppConfig();

            assert.strictEqual(config.commands.length, 1);
            assert.strictEqual(config.commands[0].code, 'GOOD');
        });
    });

    suite('normalizeAppConfig', () => {
        test('is an identity transform on a fully-valid AppConfig', () => {
            const testConfig: AppConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ],
                features: [
                    {
                        code: 'DEBUG',
                        name: 'Debug Mode',
                        description: 'Enables debugging flags',
                        environment: {
                            whitelist: ['DEBUG'],
                            blacklist: ['SILENT']
                        }
                    }
                ]
            };

            assert.deepStrictEqual(normalizeAppConfig(testConfig), testConfig);
        });

        test('returns default config for non-object input', () => {
            assert.deepStrictEqual(normalizeAppConfig(null), getDefaultAppConfig());
            assert.deepStrictEqual(normalizeAppConfig('not an object'), getDefaultAppConfig());
        });

        test('returns default config when commands is missing or not an array', () => {
            assert.deepStrictEqual(normalizeAppConfig({}), getDefaultAppConfig());
            assert.deepStrictEqual(normalizeAppConfig({ commands: 'nope' }), getDefaultAppConfig());
        });

        test('defaults invalid commandType to shell', () => {
            const raw = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'not-a-real-type'
                    }
                ]
            };

            const normalized = normalizeAppConfig(raw);

            assert.strictEqual(normalized.commands[0].commandType, 'shell');
        });

        test('filters non-string entries out of whitelist/blacklist', () => {
            const raw = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ],
                features: [
                    {
                        code: 'MIXED',
                        name: 'Mixed',
                        environment: {
                            whitelist: ['GOOD', 42, null, 'ALSO_GOOD'],
                            blacklist: 'not-an-array'
                        }
                    }
                ]
            };

            const normalized = normalizeAppConfig(raw);

            assert.deepStrictEqual(normalized.features![0].environment.whitelist, ['GOOD', 'ALSO_GOOD']);
            assert.deepStrictEqual(normalized.features![0].environment.blacklist, []);
        });

        test('filters out features missing code or name', () => {
            const raw = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ],
                features: [
                    { code: 'HAS_BOTH', name: 'Has Both' },
                    { code: 'ONLY_CODE' },
                    { name: 'Only Name' }
                ]
            };

            const normalized = normalizeAppConfig(raw);

            assert.strictEqual(normalized.features!.length, 1);
            assert.strictEqual(normalized.features![0].code, 'HAS_BOTH');
        });
    });

    suite('appCommandsFileExists', () => {
        test('should return true when file exists', () => {
            sandbox.stub(fs, 'existsSync').returns(true);

            const exists = appCommandsFileExists();

            assert.strictEqual(exists, true);
        });

        test('should return false when file does not exist', () => {
            sandbox.stub(fs, 'existsSync').returns(false);

            const exists = appCommandsFileExists();

            assert.strictEqual(exists, false);
        });

        test('should return false when fs.existsSync throws', () => {
            sandbox.stub(fs, 'existsSync').throws(new Error('File system error'));

            const exists = appCommandsFileExists();

            assert.strictEqual(exists, false);
        });
    });

    suite('saveAppConfig', () => {
        test('should save config to correct path', () => {
            const testConfig: AppConfig = {
                commands: [
                    {
                        code: 'TEST',
                        description: 'Test Command',
                        command: 'echo test',
                        commandType: 'shell'
                    }
                ]
            };

            const mkdirSyncStub = sandbox.stub(fs, 'mkdirSync');
            const writeFileSyncStub = sandbox.stub(fs, 'writeFileSync');
            const existsSyncStub = sandbox.stub(fs, 'existsSync').returns(false);

            saveAppConfig(testConfig);

            assert.strictEqual(mkdirSyncStub.calledOnce, true);
            assert.strictEqual(mkdirSyncStub.firstCall.args[0], '/test/workspace/.vscode');
            assert.deepStrictEqual(mkdirSyncStub.firstCall.args[1], { recursive: true });

            assert.strictEqual(writeFileSyncStub.calledOnce, true);
            assert.strictEqual(writeFileSyncStub.firstCall.args[0], '/test/workspace/.vscode/app_commands.jsonc');
            assert.strictEqual(writeFileSyncStub.firstCall.args[1], JSON.stringify(testConfig, null, 2));
            assert.strictEqual(writeFileSyncStub.firstCall.args[2], 'utf8');
        });

        test('should not create directory if it already exists', () => {
            const testConfig: AppConfig = {
                commands: []
            };

            const mkdirSyncStub = sandbox.stub(fs, 'mkdirSync');
            const writeFileSyncStub = sandbox.stub(fs, 'writeFileSync');
            const existsSyncStub = sandbox.stub(fs, 'existsSync').returns(true);

            saveAppConfig(testConfig);

            assert.strictEqual(mkdirSyncStub.called, false);
            assert.strictEqual(writeFileSyncStub.calledOnce, true);
        });
    });

    suite('getDefaultAppConfig', () => {
        test('should return consistent default configuration', () => {
            const config1 = getDefaultAppConfig();
            const config2 = getDefaultAppConfig();

            assert.deepStrictEqual(config1, config2);
            assert.strictEqual(config1.commands.length, 3);
            assert.strictEqual(config1.commands[0].code, 'RAILS');
            assert.strictEqual(config1.commands[1].code, 'JOBS');
            assert.strictEqual(config1.commands[2].code, 'WEBPACK');
        });
    });
});
