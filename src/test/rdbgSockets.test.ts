import * as assert from 'assert';
import * as sinon from 'sinon';
import * as vscode from 'vscode';
import * as os from 'os';
import * as path from 'path';
import * as rdbgSockets from '../rdbgSockets';
import { RdbgSocketPath } from '../types';
import * as utils from '../utils';
import { FsHelper } from '../fsHelper';

// Compose the expected per-user socket directory the same way the source does, so
// the tests never hardcode a literal path (which would be wrong on other machines/OSes).
const expectedSockDir = path.join(os.tmpdir(), 'rdbg-socks-' + os.userInfo().username);

let unlinkStub: sinon.SinonStub;

suite('rdbgSockets', () => {
  let sandbox: sinon.SinonSandbox;

  setup(() => {
    sandbox = sinon.createSandbox();
    // Mock workspaceHash to return a predictable value
    sandbox.stub(utils, 'workspaceHash').returns('mock-hash-1234');
    unlinkStub = sandbox.stub();
    sandbox.replace(require('fs'), 'unlink', unlinkStub);
    sandbox.stub(require('../utils'), 'unlinkSocket');
    sandbox.stub(require('../utils'), 'listRdbgSocks');
    sandbox.stub(require('../utils'), 'extractPidFromRdbgSocketPath');
    
    // Mock vscode.workspace.getConfiguration
    if (!vscode.workspace) {
      (vscode as any).workspace = {};
    }
    if (!vscode.workspace.getConfiguration) {
      vscode.workspace.getConfiguration = sandbox.stub();
    } else if (!(vscode.workspace.getConfiguration as any).isSinonProxy) {
      sandbox.stub(vscode.workspace, 'getConfiguration');
    } else {
      // Already stubbed by a previous suite's pollution; reset behavior so
      // this suite does not depend on what that suite configured.
      (vscode.workspace.getConfiguration as sinon.SinonStub).resetBehavior();
    }
    // Provide a default config mock so helpers like getRdbgSocketDirEnvPrefix()
    // (now reached via waitForRdbgSocket) resolve to setting defaults. Individual
    // tests can override this with their own configMock via .returns(...).
    (vscode.workspace.getConfiguration as sinon.SinonStub).returns({
      get: (_key: string, defaultValue?: any) => defaultValue
    });
  });

  teardown(() => {
    sandbox.restore();
  });

  suite('getRdbgSockDir', () => {
    test('returns a per-user directory under the system temp folder', () => {
      assert.strictEqual(rdbgSockets.getRdbgSockDir(), expectedSockDir);
    });

    test('includes the current username as a suffix', () => {
      assert.ok(
        rdbgSockets.getRdbgSockDir().endsWith('rdbg-socks-' + os.userInfo().username),
        'socket dir should end with rdbg-socks-<username>'
      );
    });
  });

  suite('ensureRdbgSocketDirectory', () => {
    test('should create directory if it does not exist', () => {
      const existsSyncStub = sandbox.stub(FsHelper, 'existsSync').returns(false);
      const mkdirSyncStub = sandbox.stub(FsHelper, 'mkdirSync');

      rdbgSockets.ensureRdbgSocketDirectory();

      assert.strictEqual(existsSyncStub.calledWith(expectedSockDir), true);
      assert.strictEqual(mkdirSyncStub.calledWith(expectedSockDir, { recursive: true }), true);
    });

    test('should not create directory if it already exists', () => {
      const existsSyncStub = sandbox.stub(FsHelper, 'existsSync').returns(true);
      const mkdirSyncStub = sandbox.stub(FsHelper, 'mkdirSync');

      rdbgSockets.ensureRdbgSocketDirectory();

      assert.strictEqual(existsSyncStub.calledWith(expectedSockDir), true);
      assert.strictEqual(mkdirSyncStub.called, false);
    });
  });

  test('checkAndCleanRdbgSocket keeps socket if process is running', async () => {
    const extractPidStub = require('../utils').extractPidFromRdbgSocketPath as sinon.SinonStub;
    extractPidStub.returns(1234);
    const processKillStub = sinon.stub(process, 'kill');
    // Simulate process exists (does not throw)
    const unlinkSocketStub = require('../utils').unlinkSocket as sinon.SinonStub;
    const result = await rdbgSockets.checkAndCleanRdbgSocket('/tmp/rdbg-1234-session' as RdbgSocketPath);
    assert.strictEqual(result, true);
    assert.strictEqual(unlinkSocketStub.called, false);
    processKillStub.restore();
  });

  test('checkAndCleanRdbgSocket deletes socket if process is not running', async () => {
    const extractPidStub = require('../utils').extractPidFromRdbgSocketPath as sinon.SinonStub;
    extractPidStub.returns(5678);
    const processKillStub = sinon.stub(process, 'kill').throws(new Error('No such process'));
    const unlinkSocketStub = require('../utils').unlinkSocket as sinon.SinonStub;
    const result = await rdbgSockets.checkAndCleanRdbgSocket('/tmp/rdbg-5678-session' as RdbgSocketPath);
    assert.strictEqual(result, false);
    assert.strictEqual(unlinkSocketStub.calledWith('/tmp/rdbg-5678-session'), true);
    processKillStub.restore();
  });

  test('waitForRdbgSocket returns socket when found on first attempt', async () => {
    const listRdbgSocksStub = require('../utils').listRdbgSocks as sinon.SinonStub;
    listRdbgSocksStub.resolves({ stdout: '/tmp/rdbg-1234-SESSION\n/tmp/rdbg-5678-other\n' });
    const extractPidStub = require('../utils').extractPidFromRdbgSocketPath as sinon.SinonStub;
    extractPidStub.returns(1234);
    const processKillStub = sinon.stub(process, 'kill'); // process exists -> not stale
    try {
      const result = await rdbgSockets.waitForRdbgSocket('SESSION', 3, 1);
      assert.strictEqual(result, '/tmp/rdbg-1234-SESSION');
    } finally {
      processKillStub.restore();
    }
  });

  test('waitForRdbgSocket cleans a stale socket then retries and returns the live one', async () => {
    const listRdbgSocksStub = require('../utils').listRdbgSocks as sinon.SinonStub;
    listRdbgSocksStub.resolves({ stdout: '/tmp/rdbg-1234-SESSION\n' });
    const extractPidStub = require('../utils').extractPidFromRdbgSocketPath as sinon.SinonStub;
    extractPidStub.returns(1234);
    const unlinkSocketStub = require('../utils').unlinkSocket as sinon.SinonStub;
    // First check: process missing (stale, gets cleaned); second check: process alive.
    const processKillStub = sinon.stub(process, 'kill');
    processKillStub.onFirstCall().throws(new Error('No such process'));
    processKillStub.onSecondCall().returns(true as any);
    try {
      const result = await rdbgSockets.waitForRdbgSocket('SESSION', 3, 1);
      assert.strictEqual(result, '/tmp/rdbg-1234-SESSION');
      assert.strictEqual(unlinkSocketStub.calledWith('/tmp/rdbg-1234-SESSION'), true);
      assert.strictEqual(processKillStub.callCount, 2);
    } finally {
      processKillStub.restore();
    }
  });

  test('waitForRdbgSocket throws when no socket found after maxRetries', async () => {
    const listRdbgSocksStub = require('../utils').listRdbgSocks as sinon.SinonStub;
    listRdbgSocksStub.resolves({ stdout: '/tmp/rdbg-1234-other\n' });
    await assert.rejects(
      () => rdbgSockets.waitForRdbgSocket('SESSION', 3, 1),
      /No rdbg socket found for SESSION session/
    );
  });

  test('waitForRdbgSocket scans the configured socket dir by passing RUBY_DEBUG_SOCK_DIR prefix when the setting is enabled', async () => {
    // With the custom socket directory setting enabled, socket discovery must scan the
    // same directory sockets are created in. Assert the env prefix reaches listRdbgSocks.
    const configMock = {
      get: sandbox.stub().callsFake((key: string, defaultValue?: any) => {
        if (key === 'useCustomRdbgSocketDirectory') {
          return true;
        }
        return defaultValue;
      })
    };
    (vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

    const listRdbgSocksStub = require('../utils').listRdbgSocks as sinon.SinonStub;
    listRdbgSocksStub.resolves({ stdout: '/tmp/rdbg-1234-SESSION\n' });
    const extractPidStub = require('../utils').extractPidFromRdbgSocketPath as sinon.SinonStub;
    extractPidStub.returns(1234);
    const processKillStub = sinon.stub(process, 'kill');
    try {
      await rdbgSockets.waitForRdbgSocket('SESSION', 3, 1);
      assert.strictEqual(listRdbgSocksStub.calledOnce, true);
      const passedPrefix = listRdbgSocksStub.firstCall.args[0] as string;
      assert.strictEqual(passedPrefix, `RUBY_DEBUG_SOCK_DIR=${expectedSockDir} `);
      assert.ok(passedPrefix.includes('RUBY_DEBUG_SOCK_DIR='));
    } finally {
      processKillStub.restore();
    }
  });

  test('waitForRdbgSocket passes an empty prefix to listRdbgSocks when the setting is disabled', async () => {
    const configMock = {
      get: sandbox.stub().callsFake((key: string, defaultValue?: any) => {
        if (key === 'useCustomRdbgSocketDirectory') {
          return false;
        }
        return defaultValue;
      })
    };
    (vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

    const listRdbgSocksStub = require('../utils').listRdbgSocks as sinon.SinonStub;
    listRdbgSocksStub.resolves({ stdout: '/tmp/rdbg-1234-SESSION\n' });
    const extractPidStub = require('../utils').extractPidFromRdbgSocketPath as sinon.SinonStub;
    extractPidStub.returns(1234);
    const processKillStub = sinon.stub(process, 'kill');
    try {
      await rdbgSockets.waitForRdbgSocket('SESSION', 3, 1);
      assert.strictEqual(listRdbgSocksStub.firstCall.args[0], '');
    } finally {
      processKillStub.restore();
    }
  });

  suite('getRdbgSocketDirEnvPrefix', () => {
    test('returns environment variable prefix when setting is enabled', () => {
      // Mock configuration to return true for useCustomRdbgSocketDirectory
      const configMock = {
        get: sandbox.stub().callsFake((key: string, defaultValue?: any) => {
          if (key === 'useCustomRdbgSocketDirectory') {
            return true;
          }
          return defaultValue;
        })
      };
      (vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

      const result = rdbgSockets.getRdbgSocketDirEnvPrefix();
      assert.strictEqual(result, `RUBY_DEBUG_SOCK_DIR=${expectedSockDir} `);
    });

    test('returns empty string when setting is disabled', () => {
      // Mock configuration to return false for useCustomRdbgSocketDirectory
      const configMock = {
        get: sandbox.stub().callsFake((key: string, defaultValue?: any) => {
          if (key === 'useCustomRdbgSocketDirectory') {
            return false;
          }
          return defaultValue;
        })
      };
      (vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

      const result = rdbgSockets.getRdbgSocketDirEnvPrefix();
      assert.strictEqual(result, '');
    });

    test('defaults to enabled when setting is not found', () => {
      // Mock configuration to return undefined for useCustomRdbgSocketDirectory (using default)
      const configMock = {
        get: sandbox.stub().callsFake((key: string, defaultValue?: any) => {
          if (key === 'useCustomRdbgSocketDirectory') {
            return defaultValue; // Should return the default value of true
          }
          return defaultValue;
        })
      };
      (vscode.workspace.getConfiguration as sinon.SinonStub).returns(configMock);

      const result = rdbgSockets.getRdbgSocketDirEnvPrefix();
      assert.strictEqual(result, `RUBY_DEBUG_SOCK_DIR=${expectedSockDir} `);
    });
  });
});
