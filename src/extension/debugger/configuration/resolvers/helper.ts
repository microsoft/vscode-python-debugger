/* eslint-disable @typescript-eslint/naming-convention */
// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

'use strict';

import * as path from 'path';
import { PYTHON_LANGUAGE } from '../../../common/constants';
import { getOSType, OSType } from '../../../common/platform';
import { getSearchPathEnvVarNames } from '../../../common/utils/exec';
import { EnvironmentVariables } from '../../../common/variables/types';
import { getActiveTextEditor } from '../../../common/vscodeapi';
import { LaunchRequestArguments } from '../../../types';
import * as envParser from '../../../common/variables/environment';

// Variables holding a list of directories: their case variants are combined rather than replaced.
const PATH_LIST_VARIABLES = ['Path', 'PYTHONPATH'];

function findKeys(vars: EnvironmentVariables, name: string, ostype: OSType): string[] {
    if (ostype !== OSType.Windows) {
        return Object.prototype.hasOwnProperty.call(vars, name) ? [name] : [];
    }
    const upper = name.toUpperCase();
    return Object.keys(vars).filter((key) => key.toUpperCase() === upper);
}

/**
 * Environment variable names are case-insensitive on Windows, but debugpy rejects an "env" that
 * contains keys differing only in case (e.g. both "Path" and "PATH"). Collapse such keys in the
 * completed environment into one entry.
 *
 * Key order in `env` does not say where a value came from, so the sources are passed in as well:
 * an ordinary variable takes the launch value, then the env file value, then whatever is left.
 * Directory lists are combined as env file, launch, then the remaining (system) entries.
 */
export function collapseEnvironmentVariableCase(
    env: EnvironmentVariables,
    launchVars: EnvironmentVariables,
    envFileVars: EnvironmentVariables,
    ostype: OSType = getOSType(),
): EnvironmentVariables {
    if (ostype !== OSType.Windows) {
        return env;
    }
    const result: EnvironmentVariables = { ...env };
    for (const name of Object.keys(env)) {
        const variants = findKeys(result, name, ostype);
        if (variants.length < 2) {
            continue;
        }
        const listName = PATH_LIST_VARIABLES.find((v) => v.toUpperCase() === name.toUpperCase());
        const valuesFrom = (vars: EnvironmentVariables) => findKeys(vars, name, ostype).map((key) => vars[key]);
        let finalKey: string;
        let value: string | undefined;
        if (listName) {
            finalKey = listName;
            const entries = [...valuesFrom(envFileVars), ...valuesFrom(launchVars), ...valuesFrom(result)]
                .flatMap((list) => (list ? list.split(path.delimiter) : []))
                .filter((entry) => entry.length > 0);
            value = Array.from(new Set(entries)).join(path.delimiter);
        } else {
            const source = [launchVars, envFileVars].find((vars) => findKeys(vars, name, ostype).length > 0) ?? result;
            const keys = findKeys(source, name, ostype);
            finalKey = keys[keys.length - 1];
            value = source[finalKey];
        }
        variants.forEach((key) => delete result[key]);
        result[finalKey] = value;
    }
    return result;
}

export async function getDebugEnvironmentVariables(args: LaunchRequestArguments): Promise<EnvironmentVariables> {
    const pathVariableName = getSearchPathEnvVarNames()[0];

    // Merge variables from both .env file and env json variables.
    const debugLaunchEnvVars: Record<string, string> =
        args.env && Object.keys(args.env).length > 0
            ? ({ ...args.env } as Record<string, string>)
            : ({} as Record<string, string>);
    const envFileVars = await envParser.parseFile(args.envFile, debugLaunchEnvVars);
    const env = envFileVars ? { ...envFileVars } : {};

    // "overwrite: true" to ensure that debug-configuration env variable values
    // take precedence over env file.
    envParser.mergeVariables(debugLaunchEnvVars, env, { overwrite: true });

    // Append the PYTHONPATH and PATH variables.
    envParser.appendPath(env, debugLaunchEnvVars[pathVariableName]);
    envParser.appendPythonPath(env, debugLaunchEnvVars.PYTHONPATH);

    if (typeof env[pathVariableName] === 'string' && env[pathVariableName]!.length > 0) {
        // Now merge this path with the current system path.
        // We need to do this to ensure the PATH variable always has the system PATHs as well.
        envParser.appendPath(env, process.env[pathVariableName]!);
    }
    if (typeof env.PYTHONPATH === 'string' && env.PYTHONPATH.length > 0) {
        // We didn't have a value for PATH earlier and now we do.
        // Now merge this path with the current system path.
        // We need to do this to ensure the PATH variable always has the system PATHs as well.
        envParser.appendPythonPath(env, process.env.PYTHONPATH!);
    }

    if (args.console === 'internalConsole') {
        // For debugging, when not using any terminal, then we need to provide all env variables.
        // As we're spawning the process, we need to ensure all env variables are passed.
        // Including those from the current process (i.e. everything, not just custom vars).
        envParser.mergeVariables(process.env, env);

        if (env[pathVariableName] === undefined && typeof process.env[pathVariableName] === 'string') {
            env[pathVariableName] = process.env[pathVariableName];
        }
        if (env.PYTHONPATH === undefined && typeof process.env.PYTHONPATH === 'string') {
            env.PYTHONPATH = process.env.PYTHONPATH;
        }
    }

    const ostype = getOSType();
    if (findKeys(env, 'PYTHONIOENCODING', ostype).length === 0) {
        env.PYTHONIOENCODING = 'UTF-8';
    }
    if (findKeys(env, 'PYTHONUNBUFFERED', ostype).length === 0) {
        env.PYTHONUNBUFFERED = '1';
    }

    if (args.gevent) {
        findKeys(env, 'GEVENT_SUPPORT', ostype).forEach((key) => delete env[key]);
        env.GEVENT_SUPPORT = 'True'; // this is read in pydevd_constants.py
    }

    return collapseEnvironmentVariableCase(env, debugLaunchEnvVars, envFileVars ?? {}, ostype);
}

export function getProgram(): string | undefined {
    const activeTextEditor = getActiveTextEditor();
    if (activeTextEditor && activeTextEditor.document.languageId === PYTHON_LANGUAGE) {
        return activeTextEditor.document.fileName;
    }
    return undefined;
}
