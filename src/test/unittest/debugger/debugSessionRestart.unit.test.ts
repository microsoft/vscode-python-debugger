// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

'use strict';

import { expect } from 'chai';
import * as fs from 'fs';
import * as sinon from 'sinon';
import { CancellationToken, CancellationTokenSource, Uri, WorkspaceFolder } from 'vscode';
import type { DebugConfiguration, DebugSession } from 'vscode';
import * as vscodeapi from '../../../extension/common/vscodeapi';
import * as pythonApi from '../../../extension/common/python';
import * as settings from '../../../extension/common/settings';
import { PythonDebugConfigurationService } from '../../../extension/debugger/configuration/debugConfigurationService';
import { LaunchConfigurationResolver } from '../../../extension/debugger/configuration/resolvers/launch';
import * as resolverHelper from '../../../extension/debugger/configuration/resolvers/helper';
import {
    DebugSessionTracker,
    getDebugCommandLine,
    RESTART_MATCHING_DEBUG_SESSION,
    stopMatchingDebugSessions,
} from '../../../extension/debugger/debugSessionRestart';

function createSession(id: string, configuration: DebugConfiguration, parentSession?: DebugSession): DebugSession {
    return {
        id,
        type: configuration.type,
        name: configuration.name,
        workspaceFolder: undefined,
        configuration,
        parentSession,
        customRequest: async () => undefined,
        getDebugProtocolBreakpoint: async () => undefined,
    };
}

function createConfig(overrides: Partial<DebugConfiguration> = {}): DebugConfiguration {
    return {
        name: 'Debug app.py',
        type: 'debugpy',
        request: 'launch',
        program: '/workspace/app.py',
        python: '/workspace/.venv/bin/python',
        cwd: '/workspace',
        console: 'integratedTerminal',
        ...overrides,
    };
}

suite('Debug - restart debug session', () => {
    teardown(() => {
        sinon.restore();
    });

    function stubResolverDependencies(workspaceFolders: string[], activeFile?: string) {
        sinon.stub(fs, 'existsSync').returns(true);
        sinon.stub(fs, 'statSync').returns({ isFile: () => true } as fs.Stats);
        sinon
            .stub(vscodeapi, 'getWorkspaceFolders')
            .returns(
                workspaceFolders.map(
                    (folderPath, index) => ({ uri: Uri.file(folderPath), name: folderPath, index }) as WorkspaceFolder,
                ),
            );
        sinon
            .stub(vscodeapi, 'getActiveTextEditor')
            .returns(
                activeFile
                    ? ({ document: { languageId: 'python', fileName: activeFile } } as ReturnType<
                          typeof vscodeapi.getActiveTextEditor
                      >)
                    : undefined,
            );
        sinon
            .stub(vscodeapi, 'getConfiguration')
            .returns({ get: (_key: string, defaultValue?: unknown) => defaultValue } as ReturnType<
                typeof vscodeapi.getConfiguration
            >);
        sinon.stub(settings, 'getEnvFile').returns(undefined as unknown as string);
        sinon.stub(resolverHelper, 'getDebugEnvironmentVariables').resolves({});
    }

    async function resolveLaunchConfiguration(
        config: DebugConfiguration,
        tracker: DebugSessionTracker,
        stopDebugging: sinon.SinonStub,
        token?: CancellationToken,
    ): Promise<DebugConfiguration | undefined> {
        const service = new PythonDebugConfigurationService(
            {} as never,
            new LaunchConfigurationResolver(),
            {} as never,
            async (resolvedConfiguration) => {
                await stopMatchingDebugSessions(tracker, resolvedConfiguration, stopDebugging);
            },
        );
        const resolved = await service.resolveDebugConfiguration(undefined, config);
        return service.resolveDebugConfigurationWithSubstitutedVariables(undefined, resolved!, token);
    }

    test('Stops the existing session when the command line is exactly the same', async () => {
        const tracker = new DebugSessionTracker();
        const existing = createSession('1', createConfig());
        tracker.track(existing);
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(1);
        sinon.assert.calledOnceWithExactly(stopDebugging, existing);
    });

    test('Does not stop a session for a different file', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig({ program: '/workspace/other.py' })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Does not stop a session with different arguments', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig({ args: ['--verbose'] })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig({ args: [] }), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Does not stop a session using a different interpreter', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig({ python: '/usr/bin/python3' })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Ignores attach and child sessions', async () => {
        const tracker = new DebugSessionTracker();
        const parent = createSession('parent', createConfig({ program: '/workspace/other.py' }));
        tracker.track(createSession('attach', createConfig({ request: 'attach' })));
        tracker.track(createSession('child', createConfig(), parent));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Stops every stacked session with the exact same command line', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig()));
        tracker.track(createSession('2', createConfig()));
        tracker.track(createSession('3', createConfig({ program: '/workspace/other.py' })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(2);
        expect(stopDebugging.callCount).to.equal(2);
    });

    test('Does not stop a session with different python arguments', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig({ pythonArgs: ['-O'] })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Applies platform overrides before comparing command lines', async () => {
        const platformKey = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig()));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(
            tracker,
            createConfig({ [platformKey]: { program: '/workspace/other.py' } }),
            stopDebugging,
        );

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Does not stop a session with a different cwd', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig({ cwd: '/other' })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Does not match when the resolved configuration has no cwd', async () => {
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig()));
        const stopDebugging = sinon.stub().resolves();
        const config = createConfig();
        delete config.cwd;

        const stopped = await stopMatchingDebugSessions(tracker, config, stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Applies platform overrides to cwd before comparing command lines', async () => {
        const platformKey = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig()));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(
            tracker,
            createConfig({ [platformKey]: { cwd: '/other' } }),
            stopDebugging,
        );

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Fails safe when variables are still unresolved', async () => {
        const unresolvedConfigs = [
            createConfig({ program: '${file}' }),
            createConfig({ python: '${env:HOME}/.venv/bin/python' }),
            createConfig({ pythonArgs: ['-X', 'pycache_prefix=${env:HOME}/.cache'] }),
            createConfig({ args: ['${input:pick}'] }),
            createConfig({ cwd: '${env:HOME}' }),
        ];
        for (const config of unresolvedConfigs) {
            expect(getDebugCommandLine(config)).to.equal(undefined);
        }

        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig({ args: ['${input:pick}'] })));
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(
            tracker,
            createConfig({ args: ['${input:pick}'] }),
            stopDebugging,
        );

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Treats forward and back slashes as the same path on Windows', () => {
        const forwardSlashes = createConfig({
            program: 'C:/workspace/app.py',
            python: 'C:/workspace/.venv/Scripts/python.exe',
            cwd: 'C:/workspace',
        });
        const backSlashes = createConfig({
            program: 'C:\\workspace\\app.py',
            python: 'C:\\workspace\\.venv\\Scripts\\python.exe',
            cwd: 'C:\\workspace',
        });

        expect(getDebugCommandLine(forwardSlashes, 'win32')).to.equal(getDebugCommandLine(backSlashes, 'win32'));
        expect(getDebugCommandLine(forwardSlashes, 'win32')).to.not.equal(
            getDebugCommandLine(createConfig({ ...backSlashes, program: 'C:\\workspace\\other.py' }), 'win32'),
        );
        expect(getDebugCommandLine({ ...forwardSlashes, args: ['a/b'] }, 'win32')).to.not.equal(
            getDebugCommandLine({ ...backSlashes, args: ['a\\b'] }, 'win32'),
        );
        expect(getDebugCommandLine(forwardSlashes, 'linux')).to.not.equal(getDebugCommandLine(backSlashes, 'linux'));
        expect(
            getDebugCommandLine(createConfig({ ...backSlashes, program: '\\\\?\\C:\\workspace/app.py' }), 'win32'),
        ).to.not.equal(
            getDebugCommandLine(createConfig({ ...backSlashes, program: '\\\\?\\C:\\workspace\\app.py' }), 'win32'),
        );
    });

    test('Untracked sessions are not stopped', async () => {
        const tracker = new DebugSessionTracker();
        const existing = createSession('1', createConfig());
        tracker.track(existing);
        tracker.untrack(existing);
        const stopDebugging = sinon.stub().resolves();

        const stopped = await stopMatchingDebugSessions(tracker, createConfig(), stopDebugging);

        expect(stopped).to.equal(0);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Matches on the interpreter resolved for the configured program', async () => {
        stubResolverDependencies(['/workspace'], '/clicked/app.py');
        sinon.stub(pythonApi, 'getInterpreterDetails').callsFake(async (resource?: Uri) => ({
            path: [
                resource?.fsPath.replace(/\\/g, '/').startsWith('/configured')
                    ? '/configured/.venv/bin/python'
                    : '/clicked/.venv/bin/python',
            ],
        }));
        const tracker = new DebugSessionTracker();
        const clickedInterpreterSession = createSession(
            'clicked',
            createConfig({ program: '/configured/app.py', python: '/clicked/.venv/bin/python' }),
        );
        const resolvedInterpreterSession = createSession(
            'resolved',
            createConfig({ program: '/configured/app.py', python: '/configured/.venv/bin/python' }),
        );
        tracker.track(clickedInterpreterSession);
        tracker.track(resolvedInterpreterSession);
        const stopDebugging = sinon.stub().resolves();
        const config = createConfig({ program: '/configured/app.py', [RESTART_MATCHING_DEBUG_SESSION]: true });
        delete config.python;
        delete config.cwd;

        const resolved = await resolveLaunchConfiguration(config, tracker, stopDebugging);

        expect(resolved?.python).to.equal('/configured/.venv/bin/python');
        expect(resolved).to.not.have.property(RESTART_MATCHING_DEBUG_SESSION);
        sinon.assert.calledOnceWithExactly(stopDebugging, resolvedInterpreterSession);
    });

    test('Matches a standalone file using the cwd derived by the resolver', async () => {
        stubResolverDependencies([], '/standalone/app.py');
        sinon.stub(pythonApi, 'getInterpreterDetails').resolves({ path: ['/standalone/.venv/bin/python'] });
        const tracker = new DebugSessionTracker();
        const existing = createSession(
            '1',
            createConfig({
                program: '/standalone/app.py',
                python: '/standalone/.venv/bin/python',
                cwd: '/standalone',
            }),
        );
        tracker.track(existing);
        const stopDebugging = sinon.stub().resolves();
        const config = createConfig({ program: '/standalone/app.py', [RESTART_MATCHING_DEBUG_SESSION]: true });
        delete config.python;
        delete config.cwd;

        const resolved = await resolveLaunchConfiguration(config, tracker, stopDebugging);

        expect(resolved?.cwd).to.equal(Uri.file('/standalone').fsPath);
        expect(resolved).to.not.have.property(RESTART_MATCHING_DEBUG_SESSION);
        sinon.assert.calledOnceWithExactly(stopDebugging, existing);
    });

    test('Does not restart matching sessions when resolution is cancelled', async () => {
        stubResolverDependencies(['/workspace'], '/workspace/app.py');
        sinon.stub(pythonApi, 'getInterpreterDetails').resolves({ path: ['/workspace/.venv/bin/python'] });
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig()));
        const stopDebugging = sinon.stub().resolves();
        const config = createConfig({ [RESTART_MATCHING_DEBUG_SESSION]: true });
        delete config.python;
        delete config.cwd;
        const cancellation = new CancellationTokenSource();
        cancellation.cancel();

        const resolved = await resolveLaunchConfiguration(config, tracker, stopDebugging, cancellation.token);

        expect(resolved).to.not.have.property(RESTART_MATCHING_DEBUG_SESSION);
        sinon.assert.notCalled(stopDebugging);
    });

    test('Does not restart matching sessions without the command marker', async () => {
        stubResolverDependencies(['/workspace'], '/workspace/app.py');
        sinon.stub(pythonApi, 'getInterpreterDetails').resolves({ path: ['/workspace/.venv/bin/python'] });
        const tracker = new DebugSessionTracker();
        tracker.track(createSession('1', createConfig()));
        const stopDebugging = sinon.stub().resolves();
        const config = createConfig();
        delete config.python;
        delete config.cwd;

        await resolveLaunchConfiguration(config, tracker, stopDebugging);

        sinon.assert.notCalled(stopDebugging);
    });
});
