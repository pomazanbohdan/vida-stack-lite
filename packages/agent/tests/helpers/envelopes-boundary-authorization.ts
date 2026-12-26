import { expect, spyOn } from 'bun:test';
import assert from 'node:assert/strict';
import type { TrustedProjectIdentity, ProjectAuthorizationRequest } from '../../src/contracts/public-ingress.js';
import type { RuntimeEnvelope } from '../../src/contracts/envelopes.js';
import { configuredTestContext } from '../configured-context.js';
import { expectReturned } from './expect-rejection.ts';
import {
  loadFreshEnvelopes,
  hasCreateConfiguredProjectAuthorizer,
  hasValidateRequest,
} from './envelopes-boundary-fixture.ts';

export const authorizationCases = {
  async 'normalizes a non-Error canonicalizer failure before rejecting'() {
    const envelopes = loadFreshEnvelopes();

    const envelope: RuntimeEnvelope = {
      schema: 'RuntimeEnvelope/v1',
      kind: 'quality-check',
      operation: 'runtime.read',
      sourceRevision: 'source-1',
      expectedRevision: 1,
      payload: {},
    };

    let descriptorReads = 0;

    const rejected = new Proxy(envelope, {
      ownKeys() {
        descriptorReads++;
        throw 'string canonical failure';
      },
    });

    expect(() => envelopes.validateRuntimeEnvelope(rejected)).toThrow(
      'runtime envelope rejected: string canonical failure',
    );
    expect(descriptorReads).toBeGreaterThan(0);
    const restoredEnvelope = expectReturned(() => envelopes.validateRuntimeEnvelope(envelope));
    expect(restoredEnvelope).toEqual(envelope);
    expect(restoredEnvelope).not.toBe(envelope);
  },
  async 'preserves canonicalizer failures without eager message reads or string conversion'() {
    const { validateRuntimeEnvelope } = loadFreshEnvelopes();
    let messageReads = 0;
    let errorStringConversions = 0;

    const nonError = {
      get message() {
        messageReads++;
        throw new Error('non-Error message must not be read');
      },
      toString() {
        return 'non-Error canonical failure';
      },
    };

    const nativeError = Object.assign(new Error('native canonical failure'), {
      toString() {
        errorStringConversions++;
        throw new Error('Error must not be stringified');
      },
    });

    for (const [failure, message] of [
      [null, 'null'],
      [undefined, 'undefined'],
      [nonError, 'non-Error canonical failure'],
      [nativeError, 'native canonical failure'],
    ] as const) {
      let ownKeyReads = 0;

      const input = new Proxy(
        {},
        {
          ownKeys() {
            ownKeyReads++;
            throw failure;
          },
        },
      );

      assert.throws(() => validateRuntimeEnvelope(input), { message: `runtime envelope rejected: ${message}` });
      assert.equal(ownKeyReads, 1);
    }

    assert.equal(messageReads, 0);
    assert.equal(errorStringConversions, 0);
  },
  async 'normalizes a non-Error authorization failure before denying'() {
    let descriptorReads = 0;

    const input = new Proxy(
      {},
      {
        ownKeys() {
          descriptorReads++;
          throw 'string authorization failure';
        },
      },
    );

    const cedar = await import('../../src/authorization/cedar-boundary.js');

    expect(cedar.authorizeProject(input, undefined, undefined, 'ignored-root', '', '')).toEqual({
      decision: 'deny',
      diagnostics: ['string authorization failure'],
    });
    expect(descriptorReads).toBeGreaterThan(0);
  },
  async 'rejects unauthenticated configured Cedar runtime snapshots'() {
    const loadedCedar: unknown = await import(
      String('../../src/authorization/cedar-boundary.js?config-authenticity-error')
    );

    if (!hasCreateConfiguredProjectAuthorizer(loadedCedar))
      throw new Error('isolated cedar-boundary module shape is invalid');
    const cedar = loadedCedar;

    const { config } = configuredTestContext();

    expect(() => cedar.createConfiguredProjectAuthorizer(process.cwd(), { ...config })).toThrow(
      'runtime config must come from loadRuntimeConfig',
    );
  },
  async 'preserves Cedar execution failure diagnostics and request validation'() {
    const actualCedar = await import('@cedar-policy/cedar-wasm/nodejs');
    const cedar = await import('../../src/authorization/cedar-boundary.js');
    const { repositoryRoot: root, config, context: project } = configuredTestContext();
    const projectId = project.project_ids[0];

    if (!projectId) throw new Error('Test configuration requires a project');

    const request: ProjectAuthorizationRequest = {
      principal: 'principal-1',
      role: 'developer-orchestrator',
      action: 'write',
      tenant: project.repository_id,
      project: projectId,
      resourceTenant: project.repository_id,
      resourceProject: projectId,
      registryHash: project.registry_hash,
      operationHash: 'a'.repeat(64),
    };

    const trustedIdentity: TrustedProjectIdentity = {
      schema: 'TrustedProjectIdentity/v1',
      source: 'authenticated-context',
      principal: request.principal,
      role: request.role,
      tenant: request.tenant,
      project: request.project,
      registry_hash: project.registry_hash,
    };

    // All awaits precede the spy; synchronous invocation and finally restoration cannot leak it to another body.
    const authorization = spyOn(actualCedar, 'isAuthorized').mockImplementation((value) => {
      if (!hasValidateRequest(value)) throw new Error('validateRequest flag missing');

      return {
        type: 'failure',
        errors: [{ message: 'cedar execution failure', help: null, code: null, url: null, severity: null }],
        warnings: [],
      };
    });

    try {
      expect(
        cedar.authorizeProject(
          request,
          trustedIdentity,
          project,
          root,
          config.authorization.cedar.policy,
          config.authorization.cedar.schema_text,
        ),
      ).toEqual({ decision: 'deny', diagnostics: ['cedar execution failure'] });
      expect(authorization).toHaveBeenCalledTimes(1);
    } finally {
      authorization.mockRestore();
    }

    expect(
      cedar.authorizeProject(
        request,
        trustedIdentity,
        project,
        root,
        config.authorization.cedar.policy,
        config.authorization.cedar.schema_text,
      ),
    ).toMatchObject({ decision: 'allow', diagnostics: ['policy1'] });
  },
};
