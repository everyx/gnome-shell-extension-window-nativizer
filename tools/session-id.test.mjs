#!/usr/bin/env node
/**
 * `tools/dev.sh id` is what every harness tool asks before it trusts a pid file. A session that died
 * leaves one behind, and the pid it names can be reused by anything - so these cover the answer being
 * "no session" rather than a stranger's bus address.
 *
 * Usage: node --test tools/session-id.test.mjs
 */

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEV = path.join(ROOT, 'tools', 'dev.sh');
const WL_DISPLAY = 'wayland-window-nativizer';

function withStateDir(body) {
    const dir = mkdtempSync(path.join(tmpdir(), 'wn-id-'));
    try {
        return body(dir);
    } finally {
        rmSync(dir, {recursive: true, force: true});
    }
}

function devId(dir) {
    const result = spawnSync(DEV, ['id'], {
        env: {...process.env, WN_STATE_DIR: dir},
        encoding: 'utf8',
    });
    assert.equal(result.status, 0, result.stderr);
    return result.stdout.trim();
}

test('a pid file naming a live process that is not the nested shell names no session', () => {
    withStateDir(dir => {
        const child = spawn('sleep', ['30'], {stdio: 'ignore'});
        try {
            writeFileSync(path.join(dir, 'shell.pid'), `${child.pid}\n`);
            writeFileSync(path.join(dir, 'ready'), '');
            assert.equal(devId(dir), '');
        } finally {
            child.kill('SIGKILL');
        }
    });
});

test('a pid file naming a process that is gone names no session', () => {
    withStateDir(dir => {
        const child = spawn('sleep', ['0.05'], {stdio: 'ignore'});
        const exited = new Promise(resolve => child.on('exit', resolve));
        writeFileSync(path.join(dir, 'shell.pid'), `${child.pid}\n`);
        return exited.then(() => {
            assert.equal(devId(dir), '');
        });
    });
});

test('an empty state directory names no session', () => {
    withStateDir(dir => {
        assert.equal(devId(dir), '');
    });
});

function setupFakeHarness(dir) {
    const binDir = path.join(dir, 'bin');
    const homeDir = path.join(dir, 'home');
    const runtimeDir = path.join(dir, 'runtime');
    mkdirSync(binDir, {recursive: true});
    mkdirSync(homeDir, {recursive: true});
    mkdirSync(runtimeDir, {recursive: true});

    const fakeShell = path.join(binDir, 'gnome-shell');
    writeFileSync(fakeShell, '#!/usr/bin/env node\nsetTimeout(() => {}, 30000);\n');
    chmodSync(fakeShell, 0o755);

    const fakeDbusRunSession = path.join(binDir, 'dbus-run-session');
    writeFileSync(fakeDbusRunSession, [
        '#!/usr/bin/env bash',
        'set -euo pipefail',
        'printf "%s\\n" "${WINDOW_NATIVIZER_SCALE:-}" > "$WN_STATE_DIR/started-scale"',
        `"${fakeShell}" --headless --wayland --wayland-display=${WL_DISPLAY} >/dev/null 2>&1 &`,
        'echo $! > "$WN_STATE_DIR/shell.pid"',
        'touch "$WN_STATE_DIR/ready"',
        'wait',
        '',
    ].join('\n'));
    chmodSync(fakeDbusRunSession, 0o755);

    return {binDir, homeDir, runtimeDir, fakeShell};
}

function spawnFakeShell(fakeShell, runtimeDir, scale) {
    return spawn(fakeShell, ['--headless', '--wayland', `--wayland-display=${WL_DISPLAY}`], {
        env: {
            ...process.env,
            XDG_RUNTIME_DIR: runtimeDir,
            ...(scale !== undefined ? {WINDOW_NATIVIZER_SCALE: scale} : {}),
        },
        stdio: 'ignore',
    });
}

function runDevShell(dir, harness, extraEnv = {}, args = ['shell']) {
    const env = {
        ...process.env,
        WN_STATE_DIR: dir,
        HOME: harness.homeDir,
        XDG_RUNTIME_DIR: harness.runtimeDir,
        PATH: `${harness.binDir}:${process.env.PATH}`,
        ...extraEnv,
    };
    if (!('WINDOW_NATIVIZER_SCALE' in extraEnv))
        delete env.WINDOW_NATIVIZER_SCALE;
    return spawnSync(DEV, args, {env, encoding: 'utf8'});
}

function killPidIfAlive(pid) {
    try {
        process.kill(pid, 'SIGKILL');
    } catch {
        // Already exited.
    }
}

function cleanupStartedPid(dir) {
    const pidFile = path.join(dir, 'shell.pid');
    if (existsSync(pidFile)) {
        const pid = Number(readFileSync(pidFile, 'utf8').trim());
        if (Number.isInteger(pid) && pid > 0)
            killPidIfAlive(pid);
    }
}

test('a ready session with a lost pidfile is adopted when no scale is requested', () => {
    withStateDir(dir => {
        const harness = setupFakeHarness(dir);
        const child = spawnFakeShell(harness.fakeShell, harness.runtimeDir);
        try {
            writeFileSync(path.join(dir, 'ready'), '');
            const result = runDevShell(dir, harness);
            assert.equal(result.status, 0, result.stderr);
            assert.match(result.stdout, /adopted the shell its pidfile lost/);
            assert.equal(readFileSync(path.join(dir, 'shell.pid'), 'utf8').trim(), `${child.pid}`);
            assert.equal(existsSync(path.join(dir, 'started-scale')), false);
        } finally {
            killPidIfAlive(child.pid);
            cleanupStartedPid(dir);
        }
    });
});

test('WINDOW_NATIVIZER_SCALE mismatch rejects adoption of a lost-pidfile session', () => {
    withStateDir(dir => {
        const harness = setupFakeHarness(dir);
        const child = spawnFakeShell(harness.fakeShell, harness.runtimeDir, '1.0');
        try {
            writeFileSync(path.join(dir, 'ready'), '');
            const result = runDevShell(dir, harness, {WINDOW_NATIVIZER_SCALE: '1.25'});
            assert.equal(result.status, 0, result.stderr);
            assert.doesNotMatch(result.stdout, /adopted the shell its pidfile lost/);
            assert.equal(readFileSync(path.join(dir, 'started-scale'), 'utf8').trim(), '1.25');
            assert.notEqual(readFileSync(path.join(dir, 'shell.pid'), 'utf8').trim(), `${child.pid}`);
        } finally {
            killPidIfAlive(child.pid);
            cleanupStartedPid(dir);
        }
    });
});

test('matching WINDOW_NATIVIZER_SCALE reuses a ready lost-pidfile session', () => {
    withStateDir(dir => {
        const harness = setupFakeHarness(dir);
        const child = spawnFakeShell(harness.fakeShell, harness.runtimeDir, '1.25');
        try {
            writeFileSync(path.join(dir, 'ready'), '');
            const result = runDevShell(dir, harness, {WINDOW_NATIVIZER_SCALE: '1.25'});
            assert.equal(result.status, 0, result.stderr);
            assert.match(result.stdout, /adopted the shell its pidfile lost/);
            assert.equal(readFileSync(path.join(dir, 'shell.pid'), 'utf8').trim(), `${child.pid}`);
            assert.equal(existsSync(path.join(dir, 'started-scale')), false);
        } finally {
            killPidIfAlive(child.pid);
            cleanupStartedPid(dir);
        }
    });
});

test('an unready session without ready marker is stopped instead of adopted (lost pidfile)', () => {
    withStateDir(dir => {
        const harness = setupFakeHarness(dir);
        const child = spawnFakeShell(harness.fakeShell, harness.runtimeDir);
        try {
            const result = runDevShell(dir, harness);
            assert.equal(result.status, 0, result.stderr);
            assert.doesNotMatch(result.stdout, /adopted the shell its pidfile lost/);
            assert.equal(existsSync(path.join(dir, 'started-scale')), true);
            assert.notEqual(readFileSync(path.join(dir, 'shell.pid'), 'utf8').trim(), `${child.pid}`);
        } finally {
            killPidIfAlive(child.pid);
            cleanupStartedPid(dir);
        }
    });
});

test('an unready session with a pidfile is stopped instead of adopted', () => {
    withStateDir(dir => {
        const harness = setupFakeHarness(dir);
        const child = spawnFakeShell(harness.fakeShell, harness.runtimeDir);
        try {
            writeFileSync(path.join(dir, 'shell.pid'), `${child.pid}\n`);
            const result = runDevShell(dir, harness);
            assert.equal(result.status, 0, result.stderr);
            assert.doesNotMatch(result.stdout, /adopted the shell its pidfile lost/);
            assert.equal(existsSync(path.join(dir, 'started-scale')), true);
            assert.notEqual(readFileSync(path.join(dir, 'shell.pid'), 'utf8').trim(), `${child.pid}`);
        } finally {
            killPidIfAlive(child.pid);
            cleanupStartedPid(dir);
        }
    });
});

test('a ready session in another WN_STATE_DIR is neither adopted nor stopped', () => {
    withStateDir(dirA => withStateDir(dirB => {
        const harnessA = setupFakeHarness(dirA);
        const harnessB = setupFakeHarness(dirB);
        const childA = spawnFakeShell(harnessA.fakeShell, harnessA.runtimeDir);
        try {
            writeFileSync(path.join(dirA, 'ready'), '');
            writeFileSync(path.join(dirB, 'ready'), '');
            const result = runDevShell(dirB, harnessB);
            assert.equal(result.status, 0, result.stderr);
            assert.doesNotMatch(result.stdout, /adopted the shell its pidfile lost/);
            assert.equal(existsSync(path.join(dirB, 'started-scale')), true);
            assert.doesNotThrow(() => process.kill(childA.pid, 0));
        } finally {
            killPidIfAlive(childA.pid);
            cleanupStartedPid(dirA);
            cleanupStartedPid(dirB);
        }
    }));
});
