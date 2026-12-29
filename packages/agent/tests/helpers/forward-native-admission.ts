import { readFileSync } from 'node:fs';
import path from 'node:path';

export const nativeFile = 'vida-agent/src/config/safe-repository-access.ts';

export const nativeSource = readFileSync(
  path.join(
    process.env.VIDA_ADMISSION_TEST_BUNDLE ?? path.resolve(import.meta.dirname, '../..'),
    'src/config/safe-repository-access.ts',
  ),
  'utf8',
);

export const nativeImports = [
  'node:fs',
  'node:fs/promises',
  'node:crypto',
  'neverthrow',
  'node:module',
  'node:path',
  'node:util',
  './target-critical-section.js',
  './safe-repository-decision-core.js',
  './deferred-attestation.js',
  '@openclaw/fs-safe',
  '@openclaw/fs-safe/config',
  '@openclaw/fs-safe/advanced',
  '@openclaw/fs-safe/file-lock',
  '@openclaw/fs-safe/errors',
  './fs-safe-attestation.js',
  '../contracts/forward-controller-values.js',
  '../contracts/predicate-primitives.js',
  // Sync and deferred Windows checks share one native.js load.
  ...Array.from({ length: 13 }, () => '@openclaw/fs-safe'),
];

const nativePath = "path.join(fsSafePackageRoot(), 'dist', 'native.js')";
const resolver = 'packageRequire.resolve(name)';

const matchSignature =
  'function matchesAttestedNativeBinding(binding: unknown, packageStillAttested: boolean): boolean {';

const identityGuard = 'if (!packageStillAttested || !binding) return false;';
const matchCall = 'matchesAttestedNativeBinding(binding, packageStillAttested)';

export const nativeDenials: readonly [string, string, string, number][] = [
  ['missing package validation', 'checkedFsSafePackageRoot(root, readFsSafePackageFile(root))', 'root', 1],
  [
    'missing deferred package validation',
    'checkedFsSafePackageRoot(root, await readFsSafePackageFileAsync(root))',
    'root',
    1,
  ],
  [
    'missing native validation',
    'checkedFsSafeNativePackageRoot(nativeRoot, name, entry, readFsSafePackageFile(nativeRoot))',
    'nativeRoot',
    1,
  ],
  [
    'missing deferred native validation',
    'checkedFsSafeNativePackageRoot(nativeRoot, name, entry, await readFsSafePackageFileAsync(nativeRoot))',
    'nativeRoot',
    1,
  ],
  [
    'wrong native identity',
    'checkedFsSafeNativePackageRoot(nativeRoot, name, entry,',
    'checkedFsSafeNativePackageRoot(nativeRoot, entry, name,',
    2,
  ],
  ['changed metadata decoder', 'return JSON.parse(text);', 'return {};', 1],
  ['capped Windows ancestor walk', 'visit(directory);', 'visit(directory); return;', 1],
  ['truncated ancestor walk', 'if (parent === directory) return;', 'if (path.dirname(parent) === parent) return;', 1],
  ['missing overflow probe', 'this.#limit - this.#total + 1', 'this.#limit - this.#total', 1],
  ['wrong positional offset', 'this.#positional ? this.#total : null', 'this.#positional ? 0 : null', 1],
  ['skipped read bound', 'exceedsBoundedByteBudget(this.#total, this.#limit)', 'false', 1],
  ['foreign read bound', './safe-repository-decision-core.js', './other.js', 1],
  ['missing package overflow probe', 'limit - byteLength + 1', 'limit - byteLength', 1],
  ['wrong package digest path', 'scan.append(file.logical, content);', 'scan.append(file.relative, content);', 2],
  ['missing native root recheck', 'windowsCheckReadRoot(nativeRoot, nativeFd!, label);', 'void nativeRoot;', 1],
  ['wrong package digest length', 'byteLength += count;', 'byteLength += 1;', 1],
  ['foreign canonical root', 'rootRealPath: root,', 'rootRealPath: foreignRoot,', 1],
  ['missing canonical root', 'rootRealPath: root,', '', 1],
  ['foreign root', nativePath, "path.join(foreignRoot, 'dist', 'native.js')", 2],
  ['foreign module', nativePath, "path.join(fsSafePackageRoot(), 'dist', 'foreign.js')", 2],
  ['foreign Windows root', 'windowsBindingCandidate(fsSafePackageRoot)', 'windowsBindingCandidate(foreignRoot)', 1],
  [
    'foreign deferred Windows root',
    'windowsBindingCandidate(() => root)',
    'windowsBindingCandidate(() => foreignRoot)',
    1,
  ],
  [
    'foreign shared Windows module',
    "path.join(root(), 'dist', 'native.js')",
    "path.join(root(), 'dist', 'other.js')",
    1,
  ],
  ['unresolved root', 'return fsSafeAttestedSlots().root;', 'return foreignRoot;', 1],
  [
    'foreign native package',
    "const name = '@openclaw/fs-safe-' + nativeTarget;",
    "const name = '@foreign/package-' + nativeTarget;",
    2,
  ],
  [
    'foreign require anchor',
    "createRequire(path.join(root, 'dist', 'native.js'))",
    "createRequire(path.join(root, 'other', 'native.js'))",
    2,
  ],
  ['native resolve argument', resolver, 'packageRequire.resolve(foreignName)', 2],
  ['native directory', 'const nativeRoot = path.dirname(entry);', 'const nativeRoot = foreignRoot;', 2],
  ['wrong package bytes', 'readFsSafePackageFile(root)', 'readFsSafePackageFile(otherRoot)', 1],
  ['wrong native bytes', 'readFsSafePackageFile(nativeRoot)', 'readFsSafePackageFile(root)', 1],
  [
    'wrong deferred package bytes',
    'await readFsSafePackageFileAsync(root)',
    'await readFsSafePackageFileAsync(otherRoot)',
    1,
  ],
  [
    'wrong deferred native bytes',
    'await readFsSafePackageFileAsync(nativeRoot)',
    'await readFsSafePackageFileAsync(root)',
    1,
  ],
  [
    'missing package version check',
    "metadata.name !== '@openclaw/fs-safe', metadata.version !== fsSafeVersion",
    "metadata.name !== '@openclaw/fs-safe', false",
    1,
  ],
  [
    'missing native version check',
    'metadata.name !== name, metadata.version !== fsSafeVersion',
    'metadata.name !== name, false',
    1,
  ],
  ['missing native main check', "metadata.main !== 'fs-safe-native.node'", 'false', 1],
  ['missing exact entry check', "entry !== path.join(nativeRoot, 'fs-safe-native.node')", 'false', 1],
  [
    'foreign native binary',
    "moduleRequire(path.join(nativeRoot, 'fs-safe-native.node'))",
    "moduleRequire(path.join(nativeRoot, 'foreign.node'))",
    2,
  ],
  ['foreign native target', 'return fsSafeAttestedSlots().nativeTarget;', 'return foreignTarget;', 1],
  [
    'missing Linux attestation guard',
    "!fsSafePackageAttested() || process.platform !== 'linux'",
    "false || process.platform !== 'linux'",
    1,
  ],
  [
    'missing Windows attestation guard',
    "!fsSafePackageAttested() || process.platform !== 'win32'",
    "false || process.platform !== 'win32'",
    1,
  ],
  [
    'Windows native methods read through accessors',
    'Object.getOwnPropertyDescriptor(binding, key)?.value',
    'binding[key]',
    1,
  ],
  [
    'missing second Windows live identity check',
    'return windowsLiveIdentityChanged(binding, modules, expectedMethods) ? undefined : binding;',
    'return binding;',
    1,
  ],
  [
    'replaced Windows first qualification guard',
    'if (qualifiedWindowsBinding) return;',
    'if (!qualifiedWindowsBinding) return;',
    1,
  ],
  ['changed source of the qualified Windows binding getter', 'modules?.getter ??', '', 1],
  [
    'missing Windows cache check before mutation',
    'if (modules !== undefined && !windowsModuleEntriesCurrent(modules)) return undefined;',
    '',
    1,
  ],
  ['unconditional Windows JS module loading', 'modules?.exports ??', '', 1],
  [
    'unverified resolved Windows native path',
    "path.join(nativeRoot, 'fs-safe-native.node') === modules.nativeKey",
    'true',
    2,
  ],
  [
    'unsealed Windows method list reference',
    'let qualifiedWindowsBinding: WindowsNativeBinding | undefined;',
    'windowsNativeMethods.reverse();\nlet qualifiedWindowsBinding: WindowsNativeBinding | undefined;',
    1,
  ],
  ['foreign digest map', "} from './fs-safe-attestation.js';", "} from './foreign-attestation.js';", 1],
  [
    'reassigned loader',
    'const moduleRequire = createRequire(import.meta.url);',
    'let moduleRequire = createRequire(import.meta.url); moduleRequire = foreignRequire;',
    1,
  ],
  ['shadowed loader', matchSignature, matchSignature + ' const moduleRequire = foreignRequire;', 1],
  [
    'missing private identity attestation parameter',
    matchSignature,
    'function matchesAttestedNativeBinding(binding: unknown): boolean {',
    1,
  ],
  ['missing current identity attestation gate', identityGuard, 'if (!binding) return false;', 2],
  ['late identity attestation gate', identityGuard, 'if (!binding || !packageStillAttested) return false;', 2],
  ['unchecked identity attestation flag', matchCall, 'matchesAttestedNativeBinding(binding, true)', 1],
  ['missing identity attestation argument', matchCall, 'matchesAttestedNativeBinding(binding)', 1],
  [
    'reversed identity attestation arguments',
    matchCall,
    'matchesAttestedNativeBinding(packageStillAttested, binding)',
    1,
  ],
  ['extra native call argument', resolver, 'packageRequire.resolve(name, foreignOptions)', 2],
  [
    'different Windows JS cache key',
    "const jsKey = moduleRequire.resolve(path.join(fsSafePackageRoot(), 'dist', 'native.js'));",
    "const jsKey = moduleRequire.resolve(path.join(fsSafePackageRoot(), 'dist', 'other.js'));",
    1,
  ],
  [
    'different Windows native cache key',
    "const nativeKey = moduleRequire.resolve(path.join(nativeRoot, 'fs-safe-native.node'));",
    "const nativeKey = moduleRequire.resolve(path.join(nativeRoot, 'other.node'));",
    2,
  ],
  ['changed pinned reader bound', 'before.size > BigInt(limit)', 'before.size > BigInt(limit - 1)', 2],
  [
    'changed pinned capture identity check',
    '!sameFsSafeCaptureMetadata(before, afterPath),',
    'sameFsSafeCaptureMetadata(before, afterPath),',
    1,
  ],
  ['skipped pinned ancestor verification', 'assertAncestorChain(directory, label);', 'void directory;', 1],
  [
    'changed pinned capture prefix bound',
    'Buffer.allocUnsafe(captureReadLimit(length))',
    'Buffer.allocUnsafe(length)',
    2,
  ],
  [
    'changed attestation rejection branch',
    '[no, yes][Number(Boolean(condition))]!()',
    '[yes, no][Number(Boolean(condition))]!()',
    1,
  ],
  [
    'changed attestation failure',
    'throw new Error(`safe repository access unavailable: ${message}`);',
    'throw new Error(message);',
    1,
  ],
];

export const abiSelectors = [
  ['Number(Boolean(glibcVersionRuntime))', 'Number(Boolean(true))'],
  ['Number(Boolean(glibcVersionRuntime))', "Number(Boolean(process.arch === 'x64'))"],
  ['.report?.getReport?.()', '.report?.otherReport?.()'],
] as const;

const protectedSuffixes = [
  ['object assignment', '({ loader: moduleRequire } = foreignBindings);'],
  ['array assignment', '[moduleRequire] = foreignBindings;'],
  ['nested member assignment', 'moduleRequire.loader.value = foreignBinding;'],
  ['member update', 'moduleRequire.loader.value++;'],
  ['function parameter', 'function unrelated(moduleRequire) {}'],
  ['catch pattern', 'try {} catch ({ loader: moduleRequire }) {}'],
  ['named class expression', 'const unrelated = class moduleRequire {};'],
] as const;

export const nativeAdditions = [
  ['sealed native admission rejects reassigned package validation', 'checkedFsSafePackageRoot = otherValidator;'],
  ['sealed native admission rejects shadowed native validation', 'function shadow(checkedFsSafeNativePackageRoot) {}'],
  ['sealed native admission rejects an external bounded reader reference', 'void BoundedRead;\n'],
  ['sealed native admission refuses an external qualification-state reference', 'void qualifiedWindowsBinding;\n'],
  ...[
    'windowsNativeUnavailable',
    'windowsLiveIdentityChanged',
    'rememberWindowsModulesSync',
    'windowsCandidateMethods',
    'windowsBindingCandidate',
    'windowsCandidateUnchanged',
    'rememberWindowsModules',
    'retainWindowsBinding',
    'windowsPackageCurrent',
    'attestWindowsCandidateAsync',
  ].map((name) => ['sealed admission refuses an external reference to ' + name, 'void ' + name + ';\n'] as const),
  [
    'new review rejects a foreign caller of the computed native resolver',
    'resolveFsSafeNativePackageRoot(foreignRoot, foreignNativeTarget);\n',
  ],
  [
    'an alias cannot introduce an extra native resolver caller',
    'const resolveOther = resolveFsSafeNativePackageRoot; resolveOther(foreignRoot, foreignTarget);',
  ],
  ...protectedSuffixes.map(([label, suffix]) => ['native boundary rejects protected ' + label, suffix] as const),
] as const;
