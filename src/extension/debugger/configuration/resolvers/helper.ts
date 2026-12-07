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
 * Combine the values of a directory list variable as env file, launch, then system. Repeated
 * directories are removed, but empty segments are kept as they can be meaningful (in PYTHONPATH
 * they stand for the current directory).
 */
function combinePathLists(values: (string | undefined)[]): string {
    const entries = values
        .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
        .flatMap((value) => value.split(path.delimiter));
    return entries.filter((entry, index) => entry === '' || entries.indexOf(entry) === index).join(path.delimiter);
}

/**
 * Environment variable names are case-insensitive on Windows, but debugpy rejects an "env" that
 * contains keys differing only in case (e.g. both "Path" and "PATH"). Collapse such keys in the
 * completed environment into one entry.
 *
 * Neither key order nor a merged value in `env` says where something came from, so the sources are
 * passed in as well. Directory lists set by the user are rebuilt from those sources, and a `null`
 * in the launch configuration still unsets them. An ordinary variable takes the launch value, then
 * the env file value, then whatever is left.
 */
export function collapseEnvironmentVariableCase(
    env: EnvironmentVariables,
    launchVars: EnvironmentVariables,
    envFileVars: EnvironmentVariables,
    systemVars: EnvironmentVariables,
    ostype: OSType = getOSType(),
): EnvironmentVariables {
    if (ostype !== OSType.Windows) {
        return env;
    }
    const result: EnvironmentVariables = { ...env };
    const valuesFrom = (vars: EnvironmentVariables, name: string) =>
        findKeys(vars, name, ostype).map((key) => vars[key]);
    const replace = (name: string, finalKey: string, value: string | undefined) => {
        findKeys(result, name, ostype).forEach((key) => delete result[key]);
        result[finalKey] = value;
    };

    for (const name of PATH_LIST_VARIABLES) {
        const fromLaunch = valuesFrom(launchVars, name);
        const fromEnvFile = valuesFrom(envFileVars, name);
        if (fromLaunch.length === 0 && fromEnvFile.length === 0) {
            continue;
        }
        if (fromLaunch.length > 0 && fromLaunch[fromLaunch.length - 1] === null) {
            replace(name, name, fromLaunch[fromLaunch.length - 1]);
            continue;
        }
        const combined = combinePathLists([...fromEnvFile, ...fromLaunch, ...valuesFrom(systemVars, name)]);
        if (combined.length > 0) {
            replace(name, name, combined);
        }
    }

    for (const name of Object.keys(result)) {
        if (findKeys(result, name, ostype).length < 2) {
            continue;
        }
        const source = [launchVars, envFileVars].find((vars) => findKeys(vars, name, ostype).length > 0) ?? result;
        const keys = findKeys(source, name, ostype);
        const finalKey = keys[keys.length - 1];
        replace(name, finalKey, source[finalKey]);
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

    return collapseEnvironmentVariableCase(env, debugLaunchEnvVars, envFileVars ?? {}, process.env, ostype);
}

export function getProgram(): string | undefined {
    const activeTextEditor = getActiveTextEditor();
    if (activeTextEditor && activeTextEditor.document.languageId === PYTHON_LANGUAGE) {
        return activeTextEditor.document.fileName;
    }
    return undefined;
}
