import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import * as toolchain from '../../bin/bun.ts';
import agentPackage from '../../package.json' with { type: 'json' };
import { z } from 'zod';

import { mkdtempSync, rmSync, mkdirSync, writeFileSync } from 'node:fs';

type InstallerModule = Pick<typeof import('../../bin/install.ts'), 'install' | 'main' | 'readPortableLock'>;

const requireInstaller = createRequire(import.meta.url);
const installerModulePath = requireInstaller.resolve('../../bin/install.ts');

const moduleRecord = z.record(z.string(), z.unknown());

function installer() {
  const loaded: unknown = requireInstaller(installerModulePath);
  assert.ok(loaded);
  const { install, main, readPortableLock } = moduleRecord.parse(loaded);
  assert.ok(install instanceof Function);
  assert.ok(main instanceof Function);
  assert.ok(readPortableLock instanceof Function);

  return { loaded, install, main, readPortableLock };
}

export const install: InstallerModule['install'] = (...args) => {
  const api = installer();
  const result: unknown = api.install.apply(api.loaded, args);

  const candidate = {
    value: result,
    isInstallerRecord(): this is { value: ReturnType<InstallerModule['install']> } {
      return (
        this.value instanceof Object &&
        !Array.isArray(this.value) &&
        Object.getPrototypeOf(this.value) === Object.prototype
      );
    },
  };

  assert.ok(candidate.isInstallerRecord());

  return candidate.value;
};

export const main: InstallerModule['main'] = (...args) => {
  const api = installer();
  const result: unknown = api.main.apply(api.loaded, args);
  assert.ok(result instanceof Promise);

  return result.then((value: void) => assert.equal(value, undefined));
};

export const readPortableLock: InstallerModule['readPortableLock'] = (...args) => {
  const api = installer();
  const result: unknown = api.readPortableLock.apply(api.loaded, args);
  assert.ok(Buffer.isBuffer(result));

  return result;
};

export const temporaryRoots = new Set<string>();

export function resetInstaller() {
  delete requireInstaller.cache[installerModulePath];

  for (const root of temporaryRoots) rmSync(root, { recursive: true, force: true });
  temporaryRoots.clear();
}

export type Options = NonNullable<Parameters<typeof install>[1]>;

export type Fixture = ReturnType<typeof fixture>;

export function fixture(dependencies: Readonly<Record<string, string>> = {}) {
  const root = mkdtempSync(path.join(os.tmpdir(), 'install-bun-toolchain-'));
  temporaryRoots.add(root);
  const pin = toolchain.readPin();
  mkdirSync(path.join(root, 'bin'));
  writeFileSync(path.join(root, '.bun-version'), `${pin}\n`);
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({
      name: 'vida-agent',
      version: '0.0.0',
      bin: agentPackage.bin,
      packageManager: `bun@${pin}`,
      engines: { bun: pin },
      dependencies,
    }),
  );
  writeFileSync(path.join(root, 'bun.lock'), '{}\n');
  writeFileSync(path.join(root, 'bunfig.toml'), '');

  for (const file of ['bin/bun.ts', 'bin/init.ts', 'bin/install.ts']) writeFileSync(path.join(root, file), '');

  return {
    root,
    pin,
    manifest: path.join(root, 'package.json'),
    lock: path.join(root, 'bun.lock'),
    npm: path.join(root, 'npm-cli.js'),
    argv: ['--project-root', root, '--repository', 'fixture', '--project', 'app=.'],
  };
}

export function installed(...args: Parameters<typeof install>) {
  let result!: ReturnType<typeof install>;
  assert.doesNotThrow(() => {
    result = install(...args);
  });

  return result;
}

export function observeReadFileSync(
  observer: (file: nodeFs.PathOrFileDescriptor, contents: string | ArrayBufferView) => void,
) {
  return new Proxy(nodeFs.readFileSync, {
    apply(target, receiver, args: Parameters<typeof nodeFs.readFileSync>) {
      const contents: unknown = target.apply(receiver, args);

      if (ArrayBuffer.isView(contents)) {
        observer(args[0], contents);

        return contents;
      }

      const text = String(contents);
      assert.equal(contents, text);
      observer(args[0], text);

      return text;
    },
  });
}
