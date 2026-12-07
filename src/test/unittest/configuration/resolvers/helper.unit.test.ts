/* eslint-disable @typescript-eslint/naming-convention */
// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

'use strict';

import { expect } from 'chai';
import * as path from 'path';
import * as sinon from 'sinon';
import * as typemoq from 'typemoq';
import { TextDocument, TextEditor } from 'vscode';
import { PYTHON_LANGUAGE } from '../../../../extension/common/constants';
import * as platform from '../../../../extension/common/platform';
import * as envParser from '../../../../extension/common/variables/environment';
import * as vscodeapi from '../../../../extension/common/vscodeapi';
import { OSType } from '../../../../extension/common/platform';
import {
    collapseEnvironmentVariableCase,
    getDebugEnvironmentVariables,
    getProgram,
} from '../../../../extension/debugger/configuration/resolvers/helper';

suite('Debugging - Helpers', () => {
    let getActiveTextEditorStub: sinon.SinonStub;

    setup(() => {
        getActiveTextEditorStub = sinon.stub(vscodeapi, 'getActiveTextEditor');
    });
    teardown(() => {
        sinon.restore();
    });

    test('Program should return filepath of active editor if file is python', () => {
        const expectedFileName = 'my.py';
        const editor = typemoq.Mock.ofType<TextEditor>();
        const doc = typemoq.Mock.ofType<TextDocument>();

        editor
            .setup((e) => e.document)
            .returns(() => doc.object)
            .verifiable(typemoq.Times.once());
        doc.setup((d) => d.languageId)
            .returns(() => PYTHON_LANGUAGE)
            .verifiable(typemoq.Times.once());
        doc.setup((d) => d.fileName)
            .returns(() => expectedFileName)
            .verifiable(typemoq.Times.once());

        getActiveTextEditorStub.returns(editor.object);

        const program = getProgram();

        expect(program).to.be.equal(expectedFileName);
    });
    test('Program should return undefined if active file is not python', () => {
        const editor = typemoq.Mock.ofType<TextEditor>();
        const doc = typemoq.Mock.ofType<TextDocument>();

        editor
            .setup((e) => e.document)
            .returns(() => doc.object)
            .verifiable(typemoq.Times.once());
        doc.setup((d) => d.languageId)
            .returns(() => 'C#')
            .verifiable(typemoq.Times.once());
        getActiveTextEditorStub.returns(editor.object);

        const program = getProgram();

        expect(program).to.be.equal(undefined, 'Not undefined');
    });
    test('Program should return undefined if there is no active editor', () => {
        getActiveTextEditorStub.returns(undefined);

        const program = getProgram();

        expect(program).to.be.equal(undefined, 'Not undefined');
    });

    suite('collapseEnvironmentVariableCase', () => {
        test('Leaves env untouched on non-Windows platforms', () => {
            const env = { Path: 'a', PATH: 'b' };
            expect(collapseEnvironmentVariableCase(env, {}, {}, {}, OSType.Linux)).to.deep.equal(env);
        });
    });

    suite('getDebugEnvironmentVariables on Windows', () => {
        const delimiter = path.delimiter;
        let processEnvStub: sinon.SinonStub;

        function setup_(systemEnv: Record<string, string>, envFileVars?: Record<string, string>) {
            sinon.stub(platform, 'getOSType').returns(OSType.Windows);
            processEnvStub = sinon.stub(process, 'env').value(systemEnv);
            sinon.stub(envParser, 'parseFile').resolves(envFileVars);
        }

        teardown(() => {
            processEnvStub?.restore();
        });

        test('Launch env value wins over inherited variable differing only in case', async () => {
            setup_({ FOO: 'system', Path: 'C:system' });

            const env = await getDebugEnvironmentVariables({
                env: { foo: 'launch' },
                console: 'internalConsole',
            } as any);

            expect(env.foo).to.equal('launch');
            expect(Object.keys(env).filter((k) => k.toUpperCase() === 'FOO')).to.deep.equal(['foo']);
        });

        test('Launch variable wins over env file variable differing only in case', async () => {
            setup_({ Path: 'C:system' }, { Foo: 'file' });

            const env = await getDebugEnvironmentVariables({ env: { FOO: 'launch' }, envFile: 'x.env' } as any);

            expect(env.FOO).to.equal('launch');
            expect(Object.keys(env).filter((k) => k.toUpperCase() === 'FOO')).to.have.length(1);
        });

        test('Does not add a default when a differently cased variable is present', async () => {
            setup_({ Path: 'system-dir' });

            const env = await getDebugEnvironmentVariables({ env: { pythonunbuffered: '0' } } as any);

            expect(env.pythonunbuffered).to.equal('0');
            expect(env).to.not.have.property('PYTHONUNBUFFERED');
        });

        test('Combines PYTHONPATH variants without losing system entries', async () => {
            setup_({ PYTHONPATH: 'system' });

            const env = await getDebugEnvironmentVariables({
                env: { PythonPath: 'launch' },
                console: 'internalConsole',
            } as any);

            expect(env.PYTHONPATH).to.equal(['launch', 'system'].join(delimiter));
            expect(env).to.not.have.property('PythonPath');
        });

        test('Rebuilds a list from its sources rather than the merged value', () => {
            const result = collapseEnvironmentVariableCase(
                { Path: 'stale', PATH: 'launch-dir' },
                { PATH: 'launch-dir' },
                {},
                { Path: 'system-dir' },
                OSType.Windows,
            );

            expect(result).to.deep.equal({ Path: ['launch-dir', 'system-dir'].join(delimiter) });
        });

        test('Keeps empty segments in a list', async () => {
            setup_({ PYTHONPATH: 'system-dir' });

            const env = await getDebugEnvironmentVariables({
                env: { PythonPath: ['a', '', 'b'].join(delimiter) },
            } as any);

            expect(env.PYTHONPATH).to.equal(['a', '', 'b', 'system-dir'].join(delimiter));
        });

        test('Keeps an explicit null unset of a list variable', async () => {
            setup_({ Path: 'system-dir' }, { Path: 'file-dir' });

            const env = await getDebugEnvironmentVariables({
                env: { PATH: null },
                envFile: 'x.env',
                console: 'internalConsole',
            } as any);

            expect(env.Path).to.equal(null);
            expect(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')).to.deep.equal(['Path']);
        });

        test('Removes repeated list entries when there is only one spelling', async () => {
            setup_({ Path: 'system-dir' }, { Path: 'shared-dir' });

            const env = await getDebugEnvironmentVariables({
                env: { Path: 'shared-dir' },
                envFile: 'x.env',
            } as any);

            expect(env.Path).to.equal(['shared-dir', 'system-dir'].join(delimiter));
        });

        test('Launch PATH entries come before the system PATH and no duplicate key remains', async () => {
            setup_({ Path: 'C:system' }, { Path: 'C:\file' });

            const env = await getDebugEnvironmentVariables({
                env: { PATH: 'C:launch' },
                envFile: 'x.env',
                console: 'internalConsole',
            } as any);

            expect(env.Path).to.equal(['C:\file', 'C:launch', 'C:system'].join(delimiter));
            expect(Object.keys(env).filter((k) => k.toUpperCase() === 'PATH')).to.deep.equal(['Path']);
        });
    });
});
