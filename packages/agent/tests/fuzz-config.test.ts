import { describe, expect, test } from 'bun:test';
import fc from 'fast-check';
import path from 'node:path';
import { assertProperty } from './helpers/assert-property.js';
import { outcome, parameters, unknownValue } from './helpers/fuzz-boundary.ts';
import { configuredTestContext } from './configured-context.ts';
import { validateProjectContext, validateResolvedPathProfile } from '../src/config/project-context.ts';
import { resolveConfigPath, validateRuntimeConfig } from '../src/config/runtime-config.ts';

const { repositoryRoot, config, context } = configuredTestContext();
const validators = [validateRuntimeConfig, validateProjectContext, validateResolvedPathProfile] as const;

describe('deterministic config fuzz boundaries', () => {
  test('config/context unknown-value validators preserve identity or fail closed', () => {
    const snapshot = validateRuntimeConfig(config, repositoryRoot);
    expect(snapshot).toEqual(config);
    expect(snapshot).not.toBe(config);
    expect(validateProjectContext(context, repositoryRoot)).toBe(context);
    const profile = context.path_profiles[0]!;
    expect(validateResolvedPathProfile(profile, repositoryRoot)).toBe(profile);

    assertProperty(
      fc.property(unknownValue, fc.integer({ min: 0, max: validators.length - 1 }), (value, index) => {
        const validate = validators[index]!;
        const result = outcome(() => validate(value, repositoryRoot));

        if (!result.returned) return;
        expect(result.value).toBeDefined();

        if (validate === validateRuntimeConfig) {
          expect(value).toEqual(result.value);
          expect(Object.is(result.value, value)).toBe(false);
        } else expect(Object.is(result.value, value)).toBe(true);
      }),
      parameters,
    );
  });

  test('repository paths never resolve outside the trusted root', () => {
    const normalizedRoot = path.resolve(repositoryRoot);
    expect(resolveConfigPath(repositoryRoot, 'src/file.ts')).toBe(path.join(normalizedRoot, 'src/file.ts'));
    expect(() => resolveConfigPath(repositoryRoot, '../outside')).toThrow(/unsafe path segment/);

    assertProperty(
      fc.property(fc.string({ maxLength: 512 }), (relative) => {
        const result = outcome(() => resolveConfigPath(repositoryRoot, relative, 'fuzz path'));

        if (result.returned) {
          const resolved = path.relative(normalizedRoot, result.value);
          expect(path.isAbsolute(resolved)).toBe(false);
          expect(resolved === '..' || resolved.startsWith('..' + path.sep)).toBe(false);
          expect(result.value).toBe(path.resolve(normalizedRoot, relative));
        }
      }),
      parameters,
    );
  });
});
