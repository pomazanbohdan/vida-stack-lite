import assert from 'node:assert/strict';
import * as nodeFs from 'node:fs';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spyOn } from 'bun:test';
import * as releaseArtifacts from '../../bin/local-release-artifacts.ts';
import * as releaseBoundary from '../../src/config/local-release-artifacts-boundary.ts';
import { releaseDigest as sha } from '../../src/config/local-release-artifacts-boundary.ts';
import { readNativeRetargetCandidate, recheckNativeRetargetCandidate } from '../../bin/repair-release-retarget.ts';
import { isStringValue } from '../../src/contracts/predicate-primitives.ts';
import { type RetargetCase, roots, folder, operation } from './release-retarget-core.ts';
import { write } from './release-retarget-candidate.ts';
import { invokeFixtureFunction, isFixtureLstatResult, read } from './release-retarget-data.ts';
import { fixture } from './release-retarget-fixture.ts';

const sourceCases: RetargetCase[] = [
  [
    'retarget expected absence still checks every ancestor of the path',
    () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      write(root, 'payload/observed.txt', 'observed');
      const observations: releaseArtifacts.SourceObservation[] = [];
      releaseArtifacts.releaseSourceInputs(root, 'payload', observations);
      const leaf = observations.find((entry) => entry.path === 'payload/observed.txt');
      assert.ok(leaf);
      const proof = { observations: [leaf, { path: 'payload/missing.txt', identity: null }] };
      recheckNativeRetargetCandidate(root, proof);

      const folder = path.join(root, 'payload');
      const present = path.join(folder, 'observed.txt');
      const absent = path.join(folder, 'missing.txt');
      let linked = false;
      const original = nodeFs.lstatSync;

      const reader = spyOn(nodeFs, 'lstatSync').mockImplementation(
        new Proxy(original, {
          apply(target, receiver, args: unknown[]) {
            if (args[0] === present) linked = true;

            if (args[0] === absent) linked = false;
            const result = invokeFixtureFunction(target, receiver, args);

            if (result !== undefined && !isFixtureLstatResult(result))
              throw new Error('fixture lstat returned an invalid stat record');
            const stat = result;

            if (stat && args[0] === folder && linked) stat.isSymbolicLink = () => true;

            return stat;
          },
        }),
      );

      try {
        assert.throws(() => recheckNativeRetargetCandidate(root, proof), /linked or non-regular path/);
      } finally {
        reader.mockRestore();
      }
    },
  ],
  [
    'retarget inventory refuses a replacement descriptor before reading its bytes',
    async () => {
      const value = await fixture();
      await value.stage();
      const relative = folder + '/retarget/candidate/payload/package.json';
      const member = releaseBoundary.releasePath(value.root, relative);
      const seal = folder + '/retarget/candidate/seal.json';
      const before = read(value.root, seal);
      const retained = path.join(value.root, 'retained-member.json');
      const replacement = path.join(value.root, 'replacement-member.json');
      writeFileSync(replacement, readFileSync(member));
      const originalOpen = nodeFs.openSync;
      const originalRead = nodeFs.readSync;
      let replacedDescriptor: number | undefined;
      let replacementReads = 0;

      const opener = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
        if (args[0] !== member) return originalOpen(...args);
        renameSync(member, retained);
        renameSync(replacement, member);
        replacedDescriptor = originalOpen(...args);

        return replacedDescriptor;
      });

      const reader = spyOn(nodeFs, 'readSync').mockImplementation(
        new Proxy(originalRead, {
          apply(target, receiver, args: unknown[]) {
            if (args[0] === replacedDescriptor) replacementReads++;

            return invokeFixtureFunction(target, receiver, args);
          },
        }),
      );

      try {
        assert.throws(() => readNativeRetargetCandidate(value.input), /release file changed before read/);
        assert.notEqual(replacedDescriptor, undefined);
        assert.equal(replacementReads, 0);
        assert.deepEqual(read(value.root, seal), before);
      } finally {
        reader.mockRestore();
        opener.mockRestore();

        if (existsSync(retained)) {
          if (existsSync(member)) renameSync(member, replacement);
          renameSync(retained, member);
        }
      }

      assert.equal(readNativeRetargetCandidate(value.input).operation_id, operation);
    },
  ],
  [
    'observed release entry checks ancestors at open and after descriptor close',
    () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      const relative = 'payload/member.txt';
      write(root, relative, 'member');
      const parent = path.join(root, 'payload');
      const retained = path.join(root, 'retained');

      const moveParent = () => {
        renameSync(parent, retained);
        symlinkSync(retained, parent, process.platform === 'win32' ? 'junction' : 'dir');
      };

      const originalOpen = nodeFs.openSync;
      const originalClose = nodeFs.closeSync;

      for (const boundary of ['open', 'close']) {
        const entry = releaseBoundary.captureReleaseEntry(root, relative);

        const witness =
          boundary === 'open'
            ? spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
                moveParent();

                return originalOpen(...args);
              })
            : spyOn(nodeFs, 'closeSync').mockImplementation((descriptor) => {
                originalClose(descriptor);
                moveParent();
              });

        try {
          assert.throws(() => entry.read(64), /linked or non-regular path/);
          assert.ok(lstatSync(parent).isSymbolicLink());
        } finally {
          witness.mockRestore();

          if (existsSync(retained)) {
            if (existsSync(parent)) nodeFs.unlinkSync(parent);
            renameSync(retained, parent);
          }
        }
      }

      const member = path.join(root, relative);
      const alias = path.join(root, 'alias.txt');
      const entry = releaseBoundary.captureReleaseEntry(root, relative);
      nodeFs.linkSync(member, alias);
      assert.throws(() => entry.read(64), /unsafe or oversized|linked or non-regular path/);
      nodeFs.unlinkSync(alias);
      const reopened = releaseBoundary.captureReleaseEntry(root, relative);
      renameSync(member, alias);
      assert.throws(() => reopened.read(64), /ENOENT|path missing/);
      renameSync(alias, member);

      const failure = new Error('fixture descriptor close failed');

      const close = spyOn(nodeFs, 'closeSync').mockImplementation((descriptor) => {
        originalClose(descriptor);
        throw failure;
      });

      try {
        assert.throws(
          () => releaseBoundary.captureReleaseEntry(root, relative).read(64),
          (error) => error === failure,
        );
      } finally {
        close.mockRestore();
      }

      assert.equal(releaseBoundary.captureReleaseEntry(root, relative).read(64).toString(), 'member');
    },
  ],
  [
    'retarget inventory binds the observed seal bytes to the parsed seal',
    async () => {
      const value = await fixture();
      await value.stage();
      const relative = folder + '/retarget/candidate/seal.json';
      const seal = releaseBoundary.releasePath(value.root, relative);
      const before = read(value.root, relative);
      const originalOpen = nodeFs.openSync;
      const originalClose = nodeFs.closeSync;
      let sealDescriptor: number | undefined;
      let changed = false;

      const opener = spyOn(nodeFs, 'openSync').mockImplementation((...args) => {
        const descriptor = originalOpen(...args);

        if (!changed && args[0] === seal) sealDescriptor = descriptor;

        return descriptor;
      });

      const closer = spyOn(nodeFs, 'closeSync').mockImplementation((descriptor) => {
        originalClose(descriptor);

        if (!changed && descriptor === sealDescriptor) {
          changed = true;
          writeFileSync(seal, Buffer.concat([before, Buffer.from('\n')]));
        }
      });

      try {
        assert.throws(() => readNativeRetargetCandidate(value.input), /candidate seal changed during inventory/);
        assert.ok(changed);
      } finally {
        closer.mockRestore();
        opener.mockRestore();
        writeFileSync(seal, before);
      }

      assert.equal(readNativeRetargetCandidate(value.input).operation_id, operation);
    },
  ],
  [
    'release Source scan preserves ordered bytes and rejects linked paths',
    () => {
      const temp = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(temp);
      const root = path.join(temp, 'content', 'root');
      const relative = 'packages/agent';
      write(root, relative + '/z/nested.ts', 'nested');
      write(root, relative + '/a.ts', 'first');
      write(root, relative + '/coverage', 'regular file with an excluded directory name');
      write(root, relative + '/node_modules/ignored.ts', 'ignored dependency');
      write(root, relative + '/.tmp/ignored.ts', 'ignored scratch');
      const observations: releaseArtifacts.SourceObservation[] = [];
      const entries = releaseArtifacts.releaseSourceInputs(root, relative, observations);
      const expectedFiles = ['a.ts', 'coverage', 'z/nested.ts'].map((name) => relative + '/' + name);
      assert.deepEqual(
        entries,
        expectedFiles.map((file) => ({ path: file, sha256: sha(read(root, file)) })),
      );
      assert.deepEqual(
        observations.map(({ path: observed }) => observed),
        [...expectedFiles, relative + '/z', relative],
      );

      const aliasedParent = path.join(temp, 'aliased-parent');
      const type = process.platform === 'win32' ? 'junction' : 'dir';
      symlinkSync(path.dirname(root), aliasedParent, type);
      assert.deepEqual(releaseArtifacts.releaseSourceInputs(path.join(aliasedParent, 'root'), relative), entries);
      const linkedRoot = path.join(temp, 'linked-root');
      symlinkSync(root, linkedRoot, type);
      assert.throws(() => releaseArtifacts.releaseSourceInputs(linkedRoot, relative), /linked root/);

      const linkedDirectory = path.join(root, relative, 'dist');
      symlinkSync(path.join(root, relative, 'z'), linkedDirectory, type);
      assert.throws(() => releaseArtifacts.releaseSourceInputs(root, relative), /linked source/);
      nodeFs.unlinkSync(linkedDirectory);

      const foreignFile = path.join(temp, 'unowned.ts');
      writeFileSync(foreignFile, 'foreign');
      nodeFs.linkSync(foreignFile, path.join(root, relative, 'linked.ts'));
      assert.throws(() => releaseArtifacts.releaseSourceInputs(root, relative), /linked or non-regular path/);
    },
  ],
  [
    'release Source scan rejects a same-content replacement during file capture',
    () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      const relative = 'packages/agent/input.ts';
      const file = path.join(root, relative);
      write(root, relative, 'source');
      let replaced = false;
      const originalRead = nodeFs.readFileSync;

      const witness = spyOn(nodeFs, 'readFileSync').mockImplementation(
        new Proxy(originalRead, {
          apply(target, receiver, args: unknown[]) {
            const bytes: unknown = invokeFixtureFunction(target, receiver, args);

            if (!replaced && isStringValue(args[0]) && path.resolve(args[0]) === file && Buffer.isBuffer(bytes)) {
              renameSync(file, path.join(root, 'old-input.ts'));
              writeFileSync(file, bytes);
              replaced = true;
            }

            return bytes;
          },
        }),
      );

      try {
        assert.throws(() => releaseArtifacts.releaseSourceInputs(root, 'packages/agent'), /Source changed during read/);
        assert.equal(replaced, true);
      } finally {
        witness.mockRestore();
      }
    },
  ],
  [
    'release Source scan skips excluded directories before validating their relative paths',
    () => {
      const root = mkdtempSync(path.join(tmpdir(), 'vida-retarget-state-'));
      roots.add(root);
      const relative = ['a', 'b', 'c', 'd'].map((segment, index) => segment.repeat(index === 3 ? 255 : 254)).join('/');
      const excluded = path.join(root, relative, 'dist');
      assert.equal(relative.length, 1020);
      mkdirSync(excluded, { recursive: true });
      assert.deepEqual(releaseArtifacts.releaseSourceInputs(root, relative), []);
      rmdirSync(excluded);
      writeFileSync(excluded, 'included file with an over-limit relative path');
      assert.throws(() => releaseArtifacts.releaseSourceInputs(root, relative), /invalid relative path/);
      assert.throws(() => releaseArtifacts.releaseSourceInputs(root, 'missing'), /Local release: path missing/);
      assert.throws(() => releaseArtifacts.releaseSourceInputs(root, 'missing/child'), /Local release: path missing/);
    },
  ],
];

export { sourceCases };
