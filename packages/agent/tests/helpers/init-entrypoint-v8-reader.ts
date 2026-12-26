import { expect } from 'bun:test';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { isFunctionValue } from '../../src/contracts/predicate-primitives.ts';
import { initializeProject } from '../../bin/init.ts';
import { observeRepository, packageRoot, validRequest, initFiles } from './init-entrypoint-v8-recovery.ts';

export async function packageReads(projectRoot: string, failure?: Error) {
  const verifiedTargets: string[] = [];
  const stableTargets: string[] = [];
  const rawTargets: string[] = [];
  let hasVerifiedReader = false;
  let hasStableReader = false;

  const accessSpy = observeRepository(packageRoot, (nativeAccess) => {
    const nativeVerifiedRead = nativeAccess.readVerifiedCaptureBytes;
    const nativeStableRead = nativeAccess.readStableBytes;
    hasVerifiedReader = isFunctionValue(nativeVerifiedRead);
    hasStableReader = isFunctionValue(nativeStableRead);

    const wrapped = {
      ...nativeAccess,
      readBytes(target: string, label: string): Buffer {
        rawTargets.push(target);

        return nativeAccess.readBytes.call(nativeAccess, target, label);
      },
      readText(target: string, label: string): string {
        rawTargets.push(target);

        return nativeAccess.readText.call(nativeAccess, target, label);
      },
    };

    if (nativeStableRead)
      Object.assign(wrapped, {
        readStableBytes(target: string, label: string): Buffer | null {
          expect(this === wrapped).toBe(true);
          stableTargets.push(target);

          return nativeStableRead.call(nativeAccess, target, label);
        },
      });

    if (nativeVerifiedRead || failure)
      Object.assign(wrapped, {
        readVerifiedCaptureBytes(target: string, label: string, maxBytes?: number): Buffer {
          expect(this === wrapped).toBe(true);
          verifiedTargets.push(target);

          if (failure && target === 'templates/AGENTS.template.md') throw failure;

          if (nativeVerifiedRead) return nativeVerifiedRead.call(nativeAccess, target, label, maxBytes);

          if (nativeStableRead) {
            const stable = nativeStableRead.call(nativeAccess, target, label);

            if (stable === null) throw new Error('required runtime package resource is absent');

            return stable;
          }

          return wrapped.readBytes(target, label);
        },
      });

    return wrapped;
  });

  try {
    if (failure) {
      await Promise.resolve(expect(initializeProject(validRequest(projectRoot))).rejects.toBe(failure));
      expect(verifiedTargets).toContain('templates/AGENTS.template.md');
      expect(stableTargets).not.toContain('templates/AGENTS.template.md');
      expect(rawTargets).not.toContain('templates/AGENTS.template.md');

      expect(initFiles.some((target) => existsSync(path.join(projectRoot, target)))).toBe(false);

      return;
    }

    const receipt = await initializeProject(validRequest(projectRoot));
    expect(receipt.status).toBe('initialized');
    expect(existsSync(path.join(projectRoot, 'AGENTS.md'))).toBe(true);
    expect(existsSync(path.join(projectRoot, '.agent', 'runtime-initialization.v1.json'))).toBe(true);
    const resourceTargets = new Set([...verifiedTargets, ...stableTargets, ...rawTargets]);
    const preferredTargets = hasVerifiedReader ? verifiedTargets : hasStableReader ? stableTargets : rawTargets;

    for (const target of [
      'package.json',
      'templates/AGENTS.template.md',
      'templates/AGENT.sidecar.template.md',
      'templates/agent-runtime.config.template.v1.yaml',
      'templates/documentation-policy.template.v1.json',
      'schemas/documentation-policy.v1.schema.json',
      'schemas/runtime-initialization.v1.schema.json',
      'instructions/development-lifecycle.md',
    ]) {
      expect(resourceTargets.has(target), `missing package resource read: ${target}`).toBe(true);
      expect(preferredTargets.includes(target), `resource bypassed the preferred package reader: ${target}`).toBe(true);
    }

    if (hasVerifiedReader || hasStableReader) expect(rawTargets).toEqual([]);
  } finally {
    accessSpy.mockRestore();
  }
}
