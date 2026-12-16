// Copyright (c) Microsoft Corporation. All rights reserved.
// Licensed under the MIT License.

'use strict';

import type { DebugConfiguration, DebugSession } from 'vscode';
import { DebuggerTypeName } from '../constants';

export const RESTART_MATCHING_DEBUG_SESSION = 'restartMatchingDebugSession';

function containsUnresolvedVariable(value: unknown): boolean {
    if (typeof value === 'string') {
        return value.includes('${');
    }
    return Array.isArray(value) && value.some(containsUnresolvedVariable);
}

function normalizePathSeparators(value: string, platform: NodeJS.Platform): string {
    if (platform !== 'win32' || /^[\\/]{2}[?.][\\/]/.test(value)) {
        return value;
    }
    return value.replace(/\//g, '\\');
}

export function getDebugCommandLine(
    config: DebugConfiguration,
    platform: NodeJS.Platform = process.platform,
): string | undefined {
    const platformKey = platform === 'win32' ? 'windows' : platform === 'darwin' ? 'osx' : 'linux';
    const platformOverrides = config[platformKey];
    if (platformOverrides && typeof platformOverrides === 'object') {
        config = { ...config, ...platformOverrides };
    }
    if (config.type !== DebuggerTypeName || config.request !== 'launch') {
        return undefined;
    }
    let target: string | undefined;
    let targetKind: string | undefined;
    if (typeof config.program === 'string' && config.program) {
        targetKind = 'program';
        target = config.program;
    } else if (typeof config.module === 'string' && config.module) {
        targetKind = 'module';
        target = config.module;
    } else if (typeof config.code === 'string' && config.code) {
        targetKind = 'code';
        target = config.code;
    }
    const python = typeof config.python === 'string' && config.python ? config.python : undefined;
    const cwd = typeof config.cwd === 'string' && config.cwd ? config.cwd : undefined;
    const pythonArgs = config.pythonArgs === undefined ? [] : config.pythonArgs;
    const args = config.args === undefined ? [] : config.args;
    if (
        !targetKind ||
        !target ||
        !python ||
        !cwd ||
        containsUnresolvedVariable([python, pythonArgs, target, args, cwd])
    ) {
        return undefined;
    }
    return JSON.stringify([
        normalizePathSeparators(python, platform),
        pythonArgs,
        targetKind,
        targetKind === 'program' ? normalizePathSeparators(target, platform) : target,
        args,
        normalizePathSeparators(cwd, platform),
    ]);
}

export class DebugSessionTracker {
    private readonly sessions = new Map<string, DebugSession>();

    public track(session: DebugSession): void {
        if (session.type === DebuggerTypeName && !session.parentSession && getDebugCommandLine(session.configuration)) {
            this.sessions.set(session.id, session);
        }
    }

    public untrack(session: DebugSession): void {
        this.sessions.delete(session.id);
    }

    public findMatching(config: DebugConfiguration): DebugSession[] {
        const commandLine = getDebugCommandLine(config);
        if (!commandLine) {
            return [];
        }
        return [...this.sessions.values()].filter(
            (session) => getDebugCommandLine(session.configuration) === commandLine,
        );
    }
}

export async function stopMatchingDebugSessions(
    tracker: DebugSessionTracker,
    config: DebugConfiguration,
    stopDebugging: (session: DebugSession) => Thenable<void>,
): Promise<number> {
    const matching = tracker.findMatching(config);
    for (const session of matching) {
        tracker.untrack(session);
        await stopDebugging(session);
    }
    return matching.length;
}
