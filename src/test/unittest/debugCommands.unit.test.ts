// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

import * as assert from 'assert';
import * as path from 'path';
import * as sinon from 'sinon';
import { Uri, WorkspaceConfiguration } from 'vscode';
import { getDebugConfiguration } from '../../extension/debugger/debugCommands';
import * as launchJsonReader from '../../extension/debugger/configuration/launch.json/launchJsonReader';
import * as vscodeapi from '../../extension/common/vscodeapi';

suite('Debugging - debugCommands', () => {
    let sandbox: sinon.SinonSandbox;

    setup(() => {
        sandbox = sinon.createSandbox();
        sandbox.stub(launchJsonReader, 'getConfigurationsByUri').resolves([]);
    });

    teardown(() => {
        sandbox.restore();
    });

    test('Default config uses the file directory as cwd when python.terminal.executeInFileDir is true', async () => {
        const config = {
            get: (key: string) => (key === 'terminal.executeInFileDir' ? true : undefined),
        } as unknown as WorkspaceConfiguration;
        sandbox.stub(vscodeapi, 'getConfiguration').returns(config);

        const file = Uri.file(path.join(__dirname, 'workspace', 'sub', 'file.py'));
        const result = await getDebugConfiguration(file);

        assert.strictEqual(result.cwd, path.dirname(file.fsPath));
    });

    test('Default config leaves cwd unset when python.terminal.executeInFileDir is false', async () => {
        const config = {
            get: (_key: string, defaultValue?: unknown) => defaultValue,
        } as unknown as WorkspaceConfiguration;
        sandbox.stub(vscodeapi, 'getConfiguration').returns(config);

        const result = await getDebugConfiguration(Uri.file(path.join(__dirname, 'workspace', 'file.py')));

        assert.strictEqual(result.cwd, undefined);
    });
});
