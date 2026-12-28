import { isDeepStrictEqual } from 'node:util';
import type {
  AssignmentExpression,
  CallExpression,
  FunctionDeclaration,
  Identifier,
  ImportDeclaration,
  Node,
  Program,
  UpdateExpression,
  VariableDeclaration,
} from '@babel/types';
import { runtimeBindingNames } from './runtime-import-bindings.ts';
import { isRecord as object } from './run-request-fields.ts';
import { isStringValue } from '../src/contracts/predicate-primitives.ts';

type Pattern = string | number | boolean | null | readonly Pattern[] | { readonly [key: string]: Pattern };

const id = (name: string): Pattern => ({ type: 'Identifier', name });
const text = (value: string): Pattern => ({ type: 'StringLiteral', value });

const member = (object: Pattern, property: string, computed = false): Pattern => ({
  type: 'MemberExpression',
  object,
  property: id(property),
  computed,
});

const call = (callee: Pattern, ...args: Pattern[]): Pattern => ({ type: 'CallExpression', callee, arguments: args });

const binary = (operator: string, left: Pattern, right: Pattern): Pattern => ({
  type: 'BinaryExpression',
  operator,
  left,
  right,
});

const unary = (operator: string, argument: Pattern): Pattern => ({
  type: 'UnaryExpression',
  operator,
  argument,
  prefix: true,
});

const logical = (operator: string, left: Pattern, right: Pattern): Pattern => ({
  type: 'LogicalExpression',
  operator,
  left,
  right,
});

const variable = (name: string, init: Pattern): Pattern => ({
  type: 'VariableDeclaration',
  kind: 'const',
  declarations: [{ type: 'VariableDeclarator', id: id(name), init }],
});

const returned = (argument: Pattern): Pattern => ({ type: 'ReturnStatement', argument });
const expression = (expression: Pattern): Pattern => ({ type: 'ExpressionStatement', expression });

function isCallExpression(value: unknown): value is CallExpression {
  return object(value) && value.type === 'CallExpression';
}

function isIdentifierNode(value: unknown): value is Identifier {
  return object(value) && value.type === 'Identifier' && isStringValue(value.name);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- AST eraser: this is the parser the rule asks for (strips as/type-assertion/non-null/paren wrappers off unknown syntax nodes).
function erased(value: unknown): unknown {
  while (
    object(value) &&
    ['TSAsExpression', 'TSTypeAssertion', 'TSNonNullExpression', 'ParenthesizedExpression'].includes(String(value.type))
  )
    value = value.expression;

  return value;
}
// Finite maintained recipes, evaluated against the caller's already-parsed AST.
// This recognizes dependency edges; sealed bytes/reviews and runtime attestation
// remain separate authorities. No generated current-source hash is an allowlist.

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isPatternArray(value: Pattern): value is readonly Pattern[] {
  return Array.isArray(value);
}

// oxlint-disable-next-line anti-slop/no-unknown-parameters -- recipe matcher: the unknown side is already-parsed syntax data walked against the finite maintained pattern (erased + isUnknownArray + field checks).
function matches(value: unknown, pattern: Pattern): boolean {
  value = erased(value);

  if (isPatternArray(pattern))
    return (
      isUnknownArray(value) &&
      value.length === pattern.length &&
      pattern.every((item, index) => matches(value[index], item))
    );

  if (object(pattern))
    return (
      object(value) &&
      Object.entries(pattern).every(([key, item]) => {
        const nested: unknown = value[key];

        return matches(nested, item);
      })
    );

  return value === pattern;
}

function initializer(fn: FunctionDeclaration | undefined, index: number): Node | null {
  return declarationInitializer(fn?.body.body[index]);
}

function declarationInitializer(statement: Node | undefined): Node | null {
  if (statement?.type !== 'VariableDeclaration' || statement.declarations.length !== 1) return null;

  return statement.declarations[0]?.init ?? null;
}

function functionMatches(fn: FunctionDeclaration | undefined, params: string[], body: Pattern[]): boolean {
  return matches(fn, {
    type: 'FunctionDeclaration',
    async: false,
    generator: false,
    params: params.map(id),
    body: { type: 'BlockStatement', body },
  });
}

const globals = [
  'moduleRequire',
  'fsSafePackageRoot',
  'fsSafePackageNativeTarget',
  'fsSafePackageAttested',
  'fsSafePackageMaxBytes',
];

const helpers = [
  'resolveFsSafePackageRoot',
  'resolveFsSafeNativePackageRoot',
  'fsSafeNativeTarget',
  'fsSafePackageTreeHash',
  'readFsSafePackageFile',
  'matchesAttestedNativeBinding',
  'loadLinuxNativeBinding',
  'loadWindowsNativeBinding',
  // tsuka-async G6 deferred-attestation surface (existence-pinned; lazy slots replace
  // the former module-load constants).
  'fsSafeAttestation',
  'fsSafeAttestedSlots',
  'computeFsSafeAttestation',
  'ensureFsSafeAttestation',
  'readFsSafePackageFileAsync',
  'resolveFsSafePackageRootAsync',
  'resolveFsSafeNativePackageRootAsync',
  'fsSafePackageTreeHashAsync',
  'matchesAttestedNativeBindingAsync',
  'matchesWindowsNativeBindingAsync',
  'loadLinuxNativeBindingAttestation',
  'loadLinuxNativeBindingAsync',
  'loadWindowsNativeBindingAttestation',
  'loadWindowsNativeBindingAsync',
  'assertLinuxNativeProviderCurrentAsync',
  'windowsLargeProviderAsync',
  'windowsDirectoryProviderAsync',
];

const imports = new Map([
  ['createRequire', 'node:module'],
  ['path', 'node:path'],
  ['realpathSync', 'node:fs'],
  ['readFileSync', 'node:fs'],
  ['closeSync', 'node:fs'],
  ['createHash', 'node:crypto'],
  ['openRootFileSync', '@openclaw/fs-safe/advanced'],
  ['fsSafePackageManifest', './fs-safe-attestation.js'],
  ['fsSafeVersion', './fs-safe-attestation.js'],
  ['fsSafePackageTreeSha256ByNativeTarget', './fs-safe-attestation.js'],
  ['createDeferredAttestation', './deferred-attestation.js'],
]);

const pinnedWindowsImports = new Map([
  ...imports,
  ['getFsSafeNativeConfig', '@openclaw/fs-safe/config'],
  ['assertNoSymlinkParentsSync', '@openclaw/fs-safe/advanced'],
  ['sameFileIdentity', '@openclaw/fs-safe/advanced'],
  ['fstatSync', 'node:fs'],
  ['lstatSync', 'node:fs'],
  ['readSync', 'node:fs'],
  ['fsConstants', 'node:fs'],
]);

const qualificationBindings = new Set([
  'windowsNativeMethods',
  'qualifiedWindowsBinding',
  'qualifiedWindowsMethods',
  'qualifiedWindowsModules',
]);

const closedWindowsNames = new Set([
  ...qualificationBindings,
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
]);

// The pinned Windows reader and its loader form one exact recipe. These declarations
// are the admission owner's expected syntax, independent of the examined package.
const pinnedWindowsRecipeSource =
  String.raw`
const maxRepositoryReadBytes = 8 * 1024 * 1024;
const boundedReadChunkBytes = 64 * 1024;
const any = (...values: readonly unknown[]): boolean => values.some(Boolean);
const choose = <T>(condition: boolean, yes: Thunk<T>, no: Thunk<T>): T => [no, yes][Number(Boolean(condition))]!();
const all = (...values: readonly unknown[]): boolean => values.every(Boolean);
const reject = (condition: boolean, message: string): void =>
  choose(
    condition,
    () => fail(message),
    () => undefined,
  );
const windowsNativeMethods = [
  'renameNoReplace',
  'renameReplace',
  'openBeneath',
  'mkdirBeneath',
  'fstatIdentity',
  'sha256File',
] as const satisfies readonly (keyof WindowsNativeBinding)[];

function windowsNativeMethodValues(binding: WindowsNativeBinding): readonly WindowsNativeMethodValue[] {
  return windowsNativeMethods.map((key): WindowsNativeMethodValue => {
    const value: unknown = Object.getOwnPropertyDescriptor(binding, key)?.value;

    return isWindowsNativeMethod(value) ? value : undefined;
  });
}

let qualifiedWindowsBinding: WindowsNativeBinding | undefined;
let qualifiedWindowsMethods: readonly WindowsNativeMethodValue[] | undefined;
interface QualifiedWindowsModules {
  readonly jsKey: string;
  readonly nativeKey: string;
  readonly jsEntry: NodeModule;
  readonly nativeEntry: NodeModule;
  readonly exports: { getNativeBinding?: () => WindowsNativeBinding | undefined };
  readonly getter: () => WindowsNativeBinding | undefined;
}
let qualifiedWindowsModules: QualifiedWindowsModules | undefined;
function windowsModuleEntriesCurrent(modules: QualifiedWindowsModules): boolean {
  return (
    moduleRequire.cache[modules.jsKey] === modules.jsEntry &&
    moduleRequire.cache[modules.nativeKey] === modules.nativeEntry &&
    modules.jsEntry.exports === modules.exports &&
    modules.nativeEntry.exports === qualifiedWindowsBinding &&
    Object.getOwnPropertyDescriptor(modules.exports, 'getNativeBinding')?.value === modules.getter
  );
}
function matchesWindowsNativeBinding(binding: WindowsNativeBinding, modules: QualifiedWindowsModules | undefined): boolean {
  if (modules === undefined) return matchesAttestedNativeBinding(binding, true);
  const nativeRoot = resolveFsSafeNativePackageRoot(fsSafePackageRoot(), fsSafePackageNativeTarget());
  return path.join(nativeRoot, 'fs-safe-native.node') === modules.nativeKey && windowsModuleEntriesCurrent(modules);
}
function assertAncestorChain(root: string, label: string): void {
  const maxDepth = process.platform === 'win32' ? Number.POSITIVE_INFINITY : 64;
  let ancestor = path.dirname(path.resolve(root));

  for (let depth = 0; depth < maxDepth; depth += 1) {
    const stats = lstatSync(ancestor);
    if (stats.isSymbolicLink() || !stats.isDirectory()) fail(label + ' has an unsafe ancestor: ' + ancestor);
    const parent = path.dirname(ancestor);
    if (parent === ancestor) return;
    ancestor = parent;
  }
}
function windowsOpenRoot(root: string, label: string) {
  const opened = openRootFileSync({
    absolutePath: root,
    rootPath: root,
    boundaryLabel: label,
    rejectHardlinks: true,
    rejectSymlinks: true,
    allowedType: 'directory',
  });
  if (!opened.ok) fail(label + ' root boundary rejected: ' + opened.reason);
  return { fd: opened.fd, stat: opened.stat };
}
function windowsCheckReadRoot(directory: string, fd: number, label: string): void {
  assertAncestorChain(directory, label);
  const byPath = lstatSync(directory, { bigint: true });
  const byFd = fstatSync(fd, { bigint: true });
  reject(
    !byPath.isDirectory() ||
      byPath.isSymbolicLink() ||
      !byFd.isDirectory() ||
      byPath.dev === 0n ||
      byPath.ino === 0n ||
      byPath.birthtimeNs <= 0n ||
      !sameFileIdentity(byPath, byFd) ||
      byPath.birthtimeNs !== byFd.birthtimeNs,
    label + ' root changed',
  );
}
function windowsNativeOpenFlags(flags: number): number {
  const cloexecValue: unknown = Object.getOwnPropertyDescriptor(fsConstants, 'O_CLOEXEC')?.value;
  return flags | (isNumberValue(cloexecValue) ? cloexecValue : 0);
}
function sameFsSafeCaptureMetadata(left: BigIntStats, right: BigIntStats): boolean {
  return (
    sameFileIdentity(left, right) &&
    left.mode === right.mode &&
    left.nlink === right.nlink &&
    left.size === right.size &&
    left.ctimeNs === right.ctimeNs &&
    left.mtimeNs === right.mtimeNs
  );
}
function readBoundedBuffer(
  fd: number,
  label: string,
  limit = maxRepositoryReadBytes,
  positional = false,
  initialSize = boundedReadChunkBytes - 1,
): Buffer {
  // Size is an allocation hint only: continue to EOF to include growth and
  // retain the one-byte overflow probe after accepting exactly the bound.
  let buffer = Buffer.allocUnsafe(Math.min(boundedReadChunkBytes, limit + 1, Math.max(1, initialSize + 1)));
  const chunks: Buffer[] = [];
  let total = 0;
  let used = 0;
  while (true) {
    const bytesRead = readSync(fd, buffer, used, buffer.length - used, positional ? total : null);
    total += bytesRead;
    used += bytesRead;
    reject(exceedsBoundedByteBudget(total, limit), label + ' exceeds the bounded repository read size');
    if (bytesRead === 0) {
      if (used > 0) chunks.push(buffer.subarray(0, used));
      return Buffer.concat(chunks, total);
    }
    if (used === buffer.length) {
      chunks.push(buffer);
      buffer = Buffer.allocUnsafe(Math.min(boundedReadChunkBytes, limit - total + 1));
      used = 0;
    }
  }
}
function captureReadLimit(limit: number): number {
  reject(
    !Number.isSafeInteger(limit) || limit <= 0 || limit > maxRepositoryReadBytes,
    'capture read bound must be a positive safe integer no greater than 8 MiB',
  );
  return limit;
}
function readExactPrefix(fd: number, label: string, length: number): Buffer {
  const prefix = Buffer.allocUnsafe(captureReadLimit(length));
  let offset = 0;
  while (offset < prefix.length) {
    const read = readSync(fd, prefix, offset, prefix.length - offset, null);
    reject(read === 0, label + ' prefix is shorter than requested');
    offset += read;
  }
  return prefix;
}
function windowsPinnedRead(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  singleLink: boolean,
) {
  const absolute = path.join(root, relative);

  const checkPath = () => {
    windowsCheckReadRoot(root, rootFd, label);
    assertNoSymlinkParentsSync({
      rootDir: root,
      targetPath: absolute,
      allowMissing: false,
      requireDirectories: false,
      messagePrefix: label,
    });
  };

  let parentFd = rootFd;
  let fileFd: number | undefined;
  const parentRelative = path.dirname(relative);

  const checkParent = () => windowsCheckReadRoot(path.dirname(absolute), parentFd, label);

  const open = () => {
    checkPath();

    if (singleLink && parentRelative !== '.') {
      parentFd = binding.openBeneath(rootFd, parentRelative, windowsNativeOpenFlags(fsConstants.O_RDONLY)).fd;
      checkParent();
    }

    fileFd = binding.openBeneath(
      parentFd,
      parentFd === rootFd ? relative : path.basename(relative),
      windowsNativeOpenFlags(fsConstants.O_RDONLY),
    ).fd;
    const before = fstatSync(fileFd, { bigint: true });
    const byPath = lstatSync(absolute, { bigint: true });

    assertPinnedFile(before, byPath, singleLink, label, relative);

    return { fd: fileFd, before };
  };

  const verify = (fd: number, before: BigIntStats) => {
    const after = fstatSync(fd, { bigint: true });
    checkPath();

    if (parentFd !== rootFd) checkParent();
    const afterPath = lstatSync(absolute, { bigint: true });
    reject(
      !after.isFile() ||
        !afterPath.isFile() ||
        afterPath.isSymbolicLink() ||
        !sameFsSafeCaptureMetadata(before, after) ||
        !sameFsSafeCaptureMetadata(before, afterPath),
      label + ' file changed: ' + relative,
    );

    return after;
  };

  const close = () => {
    try {
      if (fileFd !== undefined) closeSync(fileFd);
    } finally {
      if (parentFd !== rootFd) closeSync(parentFd);
    }
  };

  return { open, verify, close };
}

function assertPinnedFile(
  before: BigIntStats,
  byPath: BigIntStats,
  singleLink: boolean,
  label: string,
  relative: string,
) {
  reject(
    !before.isFile() ||
      !byPath.isFile() ||
      byPath.isSymbolicLink() ||
      before.dev === 0n ||
      before.ino === 0n ||
      (singleLink && before.nlink !== 1n) ||
      !sameFsSafeCaptureMetadata(before, byPath) ||
      before.size < 0n,
    label + ' file is unsafe: ' + relative,
  );
}

function windowsCapturePinnedFile<T>(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  singleLink: boolean,
  capture: PinnedCapture<T>,
): T {
  const operation = windowsPinnedRead(root, rootFd, relative, binding, label, singleLink);

  try {
    const { fd, before } = operation.open();
    const captured = capture.read(fd, before);
    const after = operation.verify(fd, before);
    capture.accept?.(captured, after);

    return captured;
  } finally {
    operation.close();
  }
}

function windowsReadPinnedFile(
  root: string,
  rootFd: number,
  relative: string,
  binding: WindowsNativeBinding,
  label: string,
  limit: number,
  singleLink: boolean,
  prefixLength?: number,
): Buffer {
  return windowsCapturePinnedFile(root, rootFd, relative, binding, label, singleLink, {
    read: (fd, before) => {
      if (prefixLength !== undefined) return readExactPrefix(fd, label, prefixLength);
      reject(before.size > BigInt(limit), label + ' file is unsafe: ' + relative);
      return readBoundedBuffer(fd, label, limit, false, Number(before.size));
    },
    accept: (bytes, after) => {
      reject(
        BigInt(bytes.length) !== (prefixLength === undefined ? after.size : BigInt(prefixLength)),
        label + ' file changed: ' + relative,
      );
    },
  });
}
function fsSafePackageTreeHash(root: string, nativeTarget: string, binding?: WindowsNativeBinding): string {
  const nativeRoot = resolveFsSafeNativePackageRoot(root, nativeTarget);
  const files = [
    ...fsSafePackageManifest.map((relative) => ({ root, relative, logical: relative })),
    ...['package.json', 'fs-safe-native.node'].map((relative) => ({
      root: nativeRoot,
      relative,
      logical: 'native/' + nativeTarget + '/' + relative,
    })),
  ].sort((left, right) => (left.logical < right.logical ? -1 : Number(left.logical > right.logical)));
  const digest = createHash('sha256');
  let totalBytes = 0;
  const label = 'fs-safe package attestation';
  let packageFd: number | undefined;
  let nativeFd: number | undefined;
  try {
    if (binding) {
      assertAncestorChain(root, label);
      assertAncestorChain(nativeRoot, label);
      packageFd = windowsOpenRoot(root, label).fd;
      nativeFd = windowsOpenRoot(nativeRoot, label).fd;
    }
    files.forEach((file) => {
      let bytes: Buffer;
      if (!binding) {
        bytes = readFsSafePackageFile(file.root, file.relative);
      } else {
        const rootFd = file.root === root ? packageFd! : nativeFd!;
        bytes = windowsReadPinnedFile(file.root, rootFd, file.relative, binding, label, fsSafePackageMaxBytes, false);
      }
      totalBytes += bytes.byteLength;
      reject(totalBytes > fsSafePackageMaxBytes, 'fs-safe package size bound exceeded');
      const fileHash = createHash('sha256').update(bytes).digest('hex');
      digest.update('file\0' + file.logical + '\0' + bytes.byteLength + '\0' + fileHash + '\0');
    });
    if (binding) {
      windowsCheckReadRoot(root, packageFd!, label);
      windowsCheckReadRoot(nativeRoot, nativeFd!, label);
    }
  } finally {
    try {
      if (nativeFd !== undefined) closeSync(nativeFd);
    } finally {
      if (packageFd !== undefined) closeSync(packageFd);
    }
  }
  return digest.digest('hex');
}
function windowsNativeUnavailable(): boolean {
  return !fsSafePackageAttested() || process.platform !== 'win32' || getFsSafeNativeConfig().mode === 'off';
}

function windowsLiveIdentityChanged(
  binding: WindowsNativeBinding,
  modules: QualifiedWindowsModules,
  expectedMethods: readonly WindowsNativeMethodValue[],
): boolean {
  return (
    windowsNativeMethodValues(binding).some((method, index) => method !== expectedMethods[index]) ||
    !windowsModuleEntriesCurrent(modules) ||
    getFsSafeNativeConfig().mode === 'off'
  );
}

function liveQualifiedWindowsBinding(): WindowsNativeBinding | undefined {
  const expectedMethods = qualifiedWindowsMethods;

  if (windowsNativeUnavailable() || !qualifiedWindowsBinding || !expectedMethods || !qualifiedWindowsModules)
    return undefined;
  const modules = qualifiedWindowsModules;

  if (!windowsModuleEntriesCurrent(modules)) return undefined;
  const binding = modules.getter.call(modules.exports);

  if (!binding || binding !== qualifiedWindowsBinding) return undefined;

  if (windowsLiveIdentityChanged(binding, modules, expectedMethods)) return undefined;

  // Recheck the same identities after the first pass reads the live configuration.
  return windowsLiveIdentityChanged(binding, modules, expectedMethods) ? undefined : binding;
}

interface WindowsBindingCandidate {
  readonly modules: QualifiedWindowsModules | undefined;
  readonly nativeModule: QualifiedWindowsModules['exports'];
  readonly getter: QualifiedWindowsModules['getter'];
  readonly binding: WindowsNativeBinding;
  readonly methods: readonly WindowsNativeMethodValue[];
}

function windowsCandidateMethods(binding: WindowsNativeBinding): readonly WindowsNativeMethodValue[] | undefined {
  const methods = windowsNativeMethodValues(binding);

  if (methods.some((method) => !isFunctionValue(method))) return undefined;

  if (
    qualifiedWindowsBinding &&
    (binding !== qualifiedWindowsBinding || methods.some((method, index) => method !== qualifiedWindowsMethods![index]))
  )
    return undefined;

  return methods;
}

function windowsBindingCandidate(root: Thunk<string>): WindowsBindingCandidate | undefined {
  const modules = qualifiedWindowsModules;

  if (modules !== undefined && !windowsModuleEntriesCurrent(modules)) return undefined;

  const requiredNativeModule: unknown =
    modules?.exports ?? moduleRequire(path.join(root(), 'dist', 'native.js'));

  const isNativeModuleExports = (value: unknown): value is QualifiedWindowsModules['exports'] =>
    isRecordValue(value) &&
    (!('getNativeBinding' in value) || value.getNativeBinding === undefined || isFunctionValue(value.getNativeBinding));

  if (!isNativeModuleExports(requiredNativeModule)) return undefined;
  const nativeModule = requiredNativeModule;
  const getterValue: unknown = Object.getOwnPropertyDescriptor(nativeModule, 'getNativeBinding')?.value;
  const isNativeGetter = (value: unknown): value is QualifiedWindowsModules['getter'] => isFunctionValue(value);
  const getter = modules?.getter ?? (isNativeGetter(getterValue) ? getterValue : undefined);

  if (!isFunctionValue(getter)) return undefined;
  const binding = getter.call(nativeModule);

  if (!binding) return undefined;
  const methods = windowsCandidateMethods(binding);

  if (!methods) return undefined;

  return { modules, nativeModule, getter, binding, methods };
}

function windowsCandidateUnchanged(candidate: WindowsBindingCandidate): boolean {
  const { modules, binding, methods } = candidate;

  return (
    !windowsNativeMethodValues(binding).some((method, index) => method !== methods[index]) &&
    (modules === undefined || windowsModuleEntriesCurrent(modules))
  );
}

function rememberWindowsModules(candidate: WindowsBindingCandidate, jsKey: string, nativeKey: string): void {
  const { nativeModule, getter, binding } = candidate;
  const jsEntry = moduleRequire.cache[jsKey];
  const nativeEntry = moduleRequire.cache[nativeKey];

  if (
    Object.getOwnPropertyDescriptor(nativeModule, 'getNativeBinding')?.value === getter &&
    jsEntry?.exports === nativeModule &&
    nativeEntry?.exports === binding
  )
    qualifiedWindowsModules = { jsKey, nativeKey, jsEntry, nativeEntry, exports: nativeModule, getter };
}

function retainWindowsBinding(candidate: WindowsBindingCandidate): WindowsNativeBinding {
  const { binding, methods } = candidate;
  qualifiedWindowsBinding ??= binding;
  qualifiedWindowsMethods ??= methods;

  return binding;
}

function windowsPackageCurrent(candidate: WindowsBindingCandidate): boolean {
  const { binding, modules } = candidate;

  if (qualifiedWindowsBinding && !matchesWindowsNativeBinding(binding, modules)) return false;
  const expected = fsSafePackageTreeSha256ByNativeTarget[fsSafePackageNativeTarget()];

  const packageStillAttested =
    expected !== undefined &&
    fsSafePackageTreeHash(
      fsSafePackageRoot(),
      fsSafePackageNativeTarget(),
      qualifiedWindowsBinding ? binding : undefined,
    ) === expected;

  return (
    packageStillAttested &&
    getFsSafeNativeConfig().mode !== 'off' &&
    matchesWindowsNativeBinding(binding, modules) &&
    windowsCandidateUnchanged(candidate)
  );
}

function rememberWindowsModulesSync(candidate: WindowsBindingCandidate): void {
  if (qualifiedWindowsBinding) return;

  // Only loaded module identities are retained; this does not attest current package bytes.
  try {
    const jsKey = moduleRequire.resolve(path.join(fsSafePackageRoot(), 'dist', 'native.js'));
    const nativeRoot = resolveFsSafeNativePackageRoot(fsSafePackageRoot(), fsSafePackageNativeTarget());
    const nativeKey = moduleRequire.resolve(path.join(nativeRoot, 'fs-safe-native.node'));
    rememberWindowsModules(candidate, jsKey, nativeKey);
  } catch {
    // An unavailable cache identity denies read-only use without changing mutation qualification.
  }
}

function loadWindowsNativeBinding(): WindowsNativeBinding | undefined {
  if (windowsNativeUnavailable()) return undefined;
  const candidate = windowsBindingCandidate(fsSafePackageRoot);

  if (!candidate || !windowsPackageCurrent(candidate)) return undefined;
  rememberWindowsModulesSync(candidate);

  return retainWindowsBinding(candidate);
}

async function loadWindowsNativeBindingAttestation(
  root: string,
  nativeTarget: string,
): Promise<WindowsNativeBinding | undefined> {
  if (getFsSafeNativeConfig().mode === 'off') return undefined;
  const candidate = windowsBindingCandidate(() => root);

  if (!candidate) return undefined;
  const { binding, modules } = candidate;

  if (qualifiedWindowsBinding && !(await matchesWindowsNativeBindingAsync(binding, modules, root, nativeTarget)))
    return undefined;

  return attestWindowsCandidateAsync(candidate, root, nativeTarget);
}

async function attestWindowsCandidateAsync(
  candidate: WindowsBindingCandidate,
  root: string,
  nativeTarget: string,
): Promise<WindowsNativeBinding | undefined> {
  const { binding, modules } = candidate;
  const expected = fsSafePackageTreeSha256ByNativeTarget[nativeTarget];

  const packageStillAttested =
    expected !== undefined &&
    (await fsSafePackageTreeHashAsync(root, nativeTarget, qualifiedWindowsBinding ? binding : undefined)) === expected;

  if (
    !packageStillAttested ||
    getFsSafeNativeConfig().mode === 'off' ||
    !(await matchesWindowsNativeBindingAsync(binding, modules, root, nativeTarget)) ||
    !windowsCandidateUnchanged(candidate)
  )
    return undefined;

  if (!qualifiedWindowsBinding) {
    // Only loaded module identities are retained; this does not attest current package bytes.
    try {
      const jsKey = moduleRequire.resolve(path.join(root, 'dist', 'native.js'));
      const nativeRoot = await resolveFsSafeNativePackageRootAsync(root, nativeTarget);
      const nativeKey = moduleRequire.resolve(path.join(nativeRoot, 'fs-safe-native.node'));
      rememberWindowsModules(candidate, jsKey, nativeKey);
    } catch {
      // An unavailable cache identity denies read-only use without changing mutation qualification.
    }
  }

  return retainWindowsBinding(candidate);
}

` +
  'function fail(message: string): never {\n  throw new Error(`safe repository access unavailable: ${message}`);\n}\n';

const parserLocations = new Set([
  'start',
  'end',
  'loc',
  'range',
  'parenStart',
  'trailingComma',
  'leadingComments',
  'innerComments',
  'trailingComments',
]);

function recipeSyntax(value: unknown, references?: Set<Identifier>): unknown {
  if (Array.isArray(value)) return value.map((item) => recipeSyntax(item, references));

  if (!object(value)) return value;

  if (isIdentifierNode(value) && closedWindowsNames.has(value.name)) references?.add(value);

  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !parserLocations.has(key))
      .map(([key, item]) => [key, recipeSyntax(item, references)]),
  );
}

interface WindowsCacheCalls {
  readonly loads: readonly CallExpression[];
  readonly recheck: CallExpression;
  readonly nativeRoot: CallExpression;
  readonly qualifiedRoot: CallExpression;
}

function windowsCacheCalls(functions: BoundaryDeclarations['functions']): WindowsCacheCalls | null {
  const module = initializer(functions.get('windowsBindingCandidate'), 2);
  const load = module?.type === 'LogicalExpression' ? erased(module.right) : null;
  const attested = initializer(functions.get('windowsPackageCurrent'), 3);

  const qualifiedRoot = initializer(functions.get('matchesWindowsNativeBinding'), 1);
  const attempt = functions.get('rememberWindowsModulesSync')?.body.body[1];

  if (
    attempt?.type !== 'TryStatement' ||
    attested?.type !== 'LogicalExpression' ||
    attested.right.type !== 'BinaryExpression' ||
    attested.right.left.type !== 'CallExpression'
  )
    return null;
  const [jsKey, nativeRoot, nativeKey] = attempt.block.body.map(declarationInitializer);

  if (
    !isCallExpression(load) ||
    jsKey?.type !== 'CallExpression' ||
    nativeKey?.type !== 'CallExpression' ||
    nativeRoot?.type !== 'CallExpression' ||
    qualifiedRoot?.type !== 'CallExpression'
  )
    return null;

  return {
    loads: [load, jsKey, nativeKey],
    recheck: attested.right.left,
    nativeRoot,
    qualifiedRoot,
  };
}

/** Collects module-identity loads inside one recipe-pinned declaration. */
// oxlint-disable-next-line anti-slop/no-unknown-parameters -- AST walker entry: the node is already-parsed recipe syntax; every access below is shape-checked (Array.isArray/object/isCallExpression/type checks) before use.
function collectLoaderCalls(node: unknown): CallExpression[] {
  const found: CallExpression[] = [];

  // oxlint-disable-next-line anti-slop/no-unknown-parameters -- same AST-walker boundary as the entry; shape-checked before each access.
  const visit = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(visit);

      return;
    }

    if (!object(value)) return;

    if (isCallExpression(value)) {
      const callee: unknown = value.callee;

      // SAFETY: every cast below is guarded by the adjacent object()/type === 'Identifier'|'MemberExpression' checks in this same expression.
      const isOwner =
        object(callee) && callee.type === 'Identifier'
          ? String((callee as { name?: string }).name) === 'moduleRequire'
          : object(callee) &&
            callee.type === 'MemberExpression' &&
            object((callee as { object?: unknown }).object) &&
            (callee as { object: { type?: string; name?: string } }).object.type === 'Identifier' &&
            (callee as { object: { name?: string } }).object.name === 'moduleRequire' &&
            object((callee as { property?: unknown }).property) &&
            (callee as { property: { type?: string; name?: string } }).property.type === 'Identifier' &&
            (callee as { property: { name?: string } }).property.name === 'resolve';

      if (isOwner) found.push(value);
    }

    for (const key of Object.keys(value)) {
      // SAFETY: object(value) checked above; Object.keys yields only own keys of the checked node.
      visit((value as Record<string, unknown>)[key]); // oxlint-disable-line anti-slop/no-unsafe-dictionary-type -- syntax-tree child walk over the already shape-checked node's own properties.
    }
  };

  visit(node);

  return found;
}

function matchPinnedWindowsRecipe(
  recipe: BoundaryDeclarations,
  actual: BoundaryDeclarations,
  references: readonly Identifier[],
): WindowsCacheCalls | null {
  const expected = new Set<Identifier>();

  for (const [recipeMap, actualMap] of [
    [recipe.functions, actual.functions],
    [recipe.constants, actual.constants],
  ] as const)
    for (const [name, declaration] of recipeMap)
      if (!isDeepStrictEqual(recipeSyntax(actualMap.get(name), expected), recipeSyntax(declaration))) return null;

  if (expected.size !== references.length || references.some((node) => !expected.has(node))) return null;

  return windowsCacheCalls(actual.functions);
}

const root = call(id('fsSafePackageRoot')),
  target = call(id('fsSafePackageNativeTarget'));

const digest: Pattern = {
  type: 'MemberExpression',
  object: id('fsSafePackageTreeSha256ByNativeTarget'),
  property: call(id('fsSafePackageNativeTarget')),
  computed: true,
};

const treeHash = call(id('fsSafePackageTreeHash'), root, target);

const metadata = (root: Pattern): Pattern =>
  call(
    id('decodePackageMetadata'),
    call(member(call(id('readFsSafePackageFile'), root, text('package.json')), 'toString'), text('utf8')),
  );

const reject = (condition: Pattern, message: string): Pattern =>
  expression(call(id('reject'), condition, text(message)));

interface BoundaryDeclarations {
  readonly functions: Map<string, FunctionDeclaration>;
  readonly constants: Map<string, VariableDeclaration>;
  readonly imported: Map<string, string>;
}

const finiteCallees = new Set(['resolveFsSafeNativePackageRoot', 'fsSafePackageTreeHash']);

type BindingRecorder = (node: Node) => boolean;

function recordDeclarationBindings(node: Node, bind: BindingRecorder): void {
  if (
    (node.type === 'ClassDeclaration' || node.type === 'ClassExpression' || node.type === 'TSEnumDeclaration') &&
    node.id
  )
    bind(node.id);

  if (node.type === 'VariableDeclarator') bind(node.id);

  if (
    node.type === 'ImportSpecifier' ||
    node.type === 'ImportDefaultSpecifier' ||
    node.type === 'ImportNamespaceSpecifier'
  )
    bind(node.local);
}

function recordCallableBindings(node: Node, bind: BindingRecorder): void {
  if (
    node.type === 'FunctionDeclaration' ||
    node.type === 'FunctionExpression' ||
    node.type === 'ArrowFunctionExpression'
  ) {
    if (node.type !== 'ArrowFunctionExpression' && node.id) bind(node.id);

    for (const parameter of node.params) bind(parameter);
  }

  if (node.type === 'CatchClause' && node.param) bind(node.param);
}

function mutatesProtectedBinding(
  node: AssignmentExpression | UpdateExpression,
  protectedBindings: ReadonlySet<string>,
  bind: BindingRecorder,
): boolean {
  let assigned: Node = node.type === 'AssignmentExpression' ? node.left : node.argument;

  while (assigned.type === 'MemberExpression' || assigned.type === 'OptionalMemberExpression')
    assigned = assigned.object;

  if (assigned.type === 'Identifier') return protectedBindings.has(assigned.name);

  return (assigned.type === 'ObjectPattern' || assigned.type === 'ArrayPattern') && bind(assigned);
}

function collectBoundaryImports(statement: ImportDeclaration, imported: Map<string, string>): void {
  if (statement.importKind === 'type') return;

  for (const specifier of statement.specifiers) {
    if (specifier.type === 'ImportDefaultSpecifier' && specifier.local.name === 'path')
      imported.set('path', statement.source.value);

    if (
      specifier.type === 'ImportSpecifier' &&
      specifier.importKind !== 'type' &&
      specifier.imported.type === 'Identifier' &&
      (specifier.local.name === 'fsConstants'
        ? specifier.imported.name === 'constants'
        : specifier.imported.name === specifier.local.name)
    )
      imported.set(specifier.local.name, statement.source.value);
  }
}

function collectBoundaryDeclarations(program: Program | null): BoundaryDeclarations {
  const functions = new Map<string, FunctionDeclaration>();
  const constants = new Map<string, VariableDeclaration>();
  const imported = new Map<string, string>();

  for (const statement of program?.body ?? []) {
    if (statement.type === 'FunctionDeclaration' && statement.id) functions.set(statement.id.name, statement);

    if (statement.type === 'VariableDeclaration')
      for (const declaration of statement.declarations)
        if (declaration.id.type === 'Identifier') constants.set(declaration.id.name, statement);

    if (statement.type === 'ImportDeclaration') collectBoundaryImports(statement, imported);
  }

  return { functions, constants, imported };
}

function hasClosedBoundaryReferences(
  functions: ReadonlyMap<string, FunctionDeclaration>,
  constants: ReadonlyMap<string, VariableDeclaration>,
  callReferences: readonly Identifier[],
  windowsCache: WindowsCacheCalls | null,
): boolean {
  const expectedReferences = new Set<Node>([...finiteCallees].flatMap((name) => functions.get(name)?.id ?? []));

  const register = (value: Node | null | undefined): void => {
    if (value?.type === 'CallExpression' && value.callee.type === 'Identifier' && finiteCallees.has(value.callee.name))
      expectedReferences.add(value.callee);
  };

  register(initializer(functions.get('fsSafePackageTreeHash'), 0));
  register(initializer(functions.get('matchesAttestedNativeBinding'), 1));

  for (const name of ['loadLinuxNativeBinding', 'loadWindowsNativeBinding']) {
    if (name === 'loadWindowsNativeBinding' && windowsCache) {
      register(windowsCache.recheck);
      register(windowsCache.nativeRoot);
      register(windowsCache.qualifiedRoot);
    } else {
      const still = initializer(functions.get(name), name === 'loadLinuxNativeBinding' ? 6 : 18);

      if (still?.type === 'LogicalExpression' && still.right.type === 'BinaryExpression') register(still.right.left);
    }
  }

  // tsuka-async G6: the sync first-use pass (DESIGN family 5) re-runs the pinned tree
  // hash once per process; that reference joins the closed synchronous set.
  const syncAttestation = functions.get('attestFsSafeRepositoryAccessSync');

  if (syncAttestation) {
    // oxlint-disable-next-line anti-slop/no-unknown-parameters -- AST walker closure: the attestation function is already-parsed syntax; every access is shape-checked before use.
    const visitSync = (value: unknown): void => {
      if (Array.isArray(value)) {
        value.forEach(visitSync);

        return;
      }

      if (!object(value)) return;

      // SAFETY: object(value) checked above; the narrow shape only reads type/callee fields for the equality test.
      const node = value as { type?: string; callee?: { type?: string; name?: string } };

      if (
        node.type === 'CallExpression' &&
        node.callee?.type === 'Identifier' &&
        node.callee.name === 'fsSafePackageTreeHash'
      ) {
        const rawNode: unknown = value;
        // SAFETY: the equality test above established CallExpression shape on the checked node.
        register(rawNode as Node);
      }

      for (const key of Object.keys(value)) {
        // SAFETY: object(value) checked above; Object.keys yields only own keys of the checked node.
        visitSync((value as Record<string, unknown>)[key]); // oxlint-disable-line anti-slop/no-unsafe-dictionary-type -- syntax-tree child walk over the already shape-checked node's own properties.
      }
    };

    visitSync(syncAttestation);
  }

  // tsuka-async G6: the former fsSafePackageAttested constant no longer exists (the
  // tree-hash call moved into the deferred compute, whose async callees are outside
  // the finite synchronous reference set), so one registered reference drops.
  return (
    expectedReferences.size === (windowsCache ? 9 : 8) &&
    callReferences.length === expectedReferences.size &&
    !callReferences.some((node) => !expectedReferences.has(node))
  );
}

export function createFsSafeNativeImportBoundary(tree: Node, file: string, parseRecipe: (source: string) => Program) {
  if (file !== 'vida-agent/src/config/safe-repository-access.ts') return { observe: () => {}, finish: () => new Set() };
  const program = tree.type === 'File' ? tree.program : tree.type === 'Program' ? tree : null;
  const declarations = collectBoundaryDeclarations(program);
  const { functions, constants, imported } = declarations;

  const windowsRecipe =
    functions.get('fsSafePackageTreeHash')?.params.length === 3
      ? collectBoundaryDeclarations(parseRecipe(pinnedWindowsRecipeSource))
      : null;

  const expectedImports = windowsRecipe ? pinnedWindowsImports : imports;
  const required = new Set([...globals, ...helpers, ...expectedImports.keys()]);
  const builtins = ['Number', 'Boolean', 'JSON', 'process'];

  if (windowsRecipe) {
    for (const name of [...windowsRecipe.functions.keys(), ...windowsRecipe.constants.keys()]) required.add(name);
    builtins.push('Array', 'BigInt', 'Buffer', 'Error', 'Math', 'Object', 'undefined');
  }

  const protectedNames = new Set([...required, ...builtins]);
  // Qualification state has closed references in the exact Windows declarations.

  const immutableNames = windowsRecipe
    ? new Set([...protectedNames].filter((name) => !qualificationBindings.has(name)))
    : protectedNames;

  const qualificationReferences: Identifier[] = [];
  const counts = new Map<string, number>();
  let ambiguous = false;
  const callReferences: Identifier[] = [];

  const bind: BindingRecorder = (node) => {
    let protectedBinding = false;

    for (const name of runtimeBindingNames(node))
      if (protectedNames.has(name)) {
        counts.set(name, (counts.get(name) ?? 0) + 1);
        protectedBinding = true;
      }

    return protectedBinding;
  };

  const observe = (node: Node): void => {
    if (node.type === 'Identifier') {
      if (finiteCallees.has(node.name)) callReferences.push(node);

      if (windowsRecipe && closedWindowsNames.has(node.name)) qualificationReferences.push(node);
    }

    recordDeclarationBindings(node, bind);
    recordCallableBindings(node, bind);

    if (node.type === 'AssignmentExpression' || node.type === 'UpdateExpression')
      if (mutatesProtectedBinding(node, immutableNames, bind)) ambiguous = true;
  };

  const property = (name: string, value: Pattern): Pattern => ({
    type: 'ObjectProperty',
    computed: false,
    key: id(name),
    value,
  });

  const arrow = (params: string[], body: Pattern): Pattern => ({
    type: 'ArrowFunctionExpression',
    async: false,
    params: params.map(id),
    body,
  });

  const digestHash = call(member(call(id('createHash'), text('sha256')), 'update'), id('bytes'));

  const frame = [
    member(id('file'), 'logical'),
    text('\0'),
    member(id('bytes'), 'byteLength'),
    text('\0'),
    id('fileHash'),
    text('\0'),
  ].reduce((left, right) => binary('+', left, right), text('file\0'));

  const treeHashBody: Pattern[] = [
    variable('nativeRoot', call(id('resolveFsSafeNativePackageRoot'), id('root'), id('nativeTarget'))),
    variable(
      'files',
      call(
        member(
          {
            type: 'ArrayExpression',
            elements: [
              {
                type: 'SpreadElement',
                argument: call(
                  member(id('fsSafePackageManifest'), 'map'),
                  arrow(['relative'], {
                    type: 'ObjectExpression',
                    properties: [
                      property('root', id('root')),
                      property('relative', id('relative')),
                      property('logical', id('relative')),
                    ],
                  }),
                ),
              },
              {
                type: 'SpreadElement',
                argument: call(
                  member(
                    { type: 'ArrayExpression', elements: [text('package.json'), text('fs-safe-native.node')] },
                    'map',
                  ),
                  arrow(['relative'], {
                    type: 'ObjectExpression',
                    properties: [
                      property('root', id('nativeRoot')),
                      property('relative', id('relative')),
                      property(
                        'logical',
                        binary(
                          '+',
                          binary('+', binary('+', text('native/'), id('nativeTarget')), text('/')),
                          id('relative'),
                        ),
                      ),
                    ],
                  }),
                ),
              },
            ],
          },
          'sort',
        ),
        arrow(['left', 'right'], {
          type: 'ConditionalExpression',
          test: binary('<', member(id('left'), 'logical'), member(id('right'), 'logical')),
          consequent: unary('-', { type: 'NumericLiteral', value: 1 }),
          alternate: call(id('Number'), binary('>', member(id('left'), 'logical'), member(id('right'), 'logical'))),
        }),
      ),
    ),
    variable('digest', call(id('createHash'), text('sha256'))),
    {
      type: 'VariableDeclaration',
      kind: 'let',
      declarations: [{ type: 'VariableDeclarator', id: id('totalBytes'), init: { type: 'NumericLiteral', value: 0 } }],
    },
    expression(
      call(
        member(id('files'), 'forEach'),
        arrow(['file'], {
          type: 'BlockStatement',
          body: [
            variable(
              'bytes',
              call(id('readFsSafePackageFile'), member(id('file'), 'root'), member(id('file'), 'relative')),
            ),
            expression({
              type: 'AssignmentExpression',
              operator: '+=',
              left: id('totalBytes'),
              right: member(id('bytes'), 'byteLength'),
            }),
            reject(binary('>', id('totalBytes'), id('fsSafePackageMaxBytes')), 'fs-safe package size bound exceeded'),
            variable('fileHash', call(member(digestHash, 'digest'), text('hex'))),
            expression(call(member(id('digest'), 'update'), frame)),
          ],
        }),
      ),
    ),
    returned(call(member(id('digest'), 'digest'), text('hex'))),
  ];

  const readerBody: Pattern[] = [
    variable(
      'opened',
      call(id('openRootFileSync'), {
        type: 'ObjectExpression',
        properties: [
          property('absolutePath', call(member(id('path'), 'join'), id('root'), id('relative'))),
          property('rootPath', id('root')),
          property('rootRealPath', id('root')),
          property('boundaryLabel', text('fs-safe package attestation')),
          property('maxBytes', id('fsSafePackageMaxBytes')),
          property('rejectHardlinks', { type: 'BooleanLiteral', value: false }),
          property('rejectSymlinks', { type: 'BooleanLiteral', value: true }),
          property('allowedType', text('file')),
        ],
      }),
    ),
    {
      type: 'IfStatement',
      test: unary('!', member(id('opened'), 'ok')),
      consequent: expression(call(id('fail'), binary('+', text('fs-safe package file is unsafe: '), id('relative')))),
      alternate: null,
    },
    {
      type: 'TryStatement',
      block: { type: 'BlockStatement', body: [returned(call(id('readFileSync'), member(id('opened'), 'fd')))] },
      handler: null,
      finalizer: { type: 'BlockStatement', body: [expression(call(id('closeSync'), member(id('opened'), 'fd')))] },
    },
  ];

  const finish = (): ReadonlySet<CallExpression> => {
    const allowed = new Set<CallExpression>();

    if (
      ambiguous ||
      [...required].some((name) => counts.get(name) !== 1) ||
      builtins.some((name) => counts.has(name)) ||
      [...expectedImports].some(([name, source]) => imported.get(name) !== source)
    )
      return allowed;

    if (
      !matches(
        constants.get('moduleRequire'),
        variable(
          'moduleRequire',
          call(id('createRequire'), {
            type: 'MemberExpression',
            computed: false,
            object: { type: 'MetaProperty', meta: id('import'), property: id('meta') },
            property: id('url'),
          }),
        ),
      ) ||
      !functionMatches(
        functions.get('fsSafeAttestedSlots'),
        [],
        [
          variable('slots', id('fsSafeAttestationSlots')),
          {
            type: 'IfStatement',
            test: logical('||', unary('!', call(member(id('fsSafeAttestation'), 'observe'))), unary('!', id('slots'))),
            consequent: expression(call(id('fail'), text('fs-safe package attestation is not established'))),
            alternate: null,
          },
          returned(id('slots')),
        ],
      ) ||
      !functionMatches(
        functions.get('fsSafePackageRoot'),
        [],
        [returned(member(call(id('fsSafeAttestedSlots')), 'root'))],
      ) ||
      !functionMatches(
        functions.get('fsSafePackageNativeTarget'),
        [],
        [returned(member(call(id('fsSafeAttestedSlots')), 'nativeTarget'))],
      ) ||
      !functionMatches(
        functions.get('fsSafePackageAttested'),
        [],
        [returned(call(member(id('fsSafeAttestation'), 'observe')))],
      )
    )
      return allowed;

    if (
      !functionMatches(
        functions.get('resolveFsSafePackageRoot'),
        [],
        [
          variable(
            'entry',
            call(id('realpathSync'), call(member(id('moduleRequire'), 'resolve'), text('@openclaw/fs-safe'))),
          ),
          variable(
            'root',
            call(member(id('path'), 'resolve'), call(member(id('path'), 'dirname'), id('entry')), text('..')),
          ),
          variable('metadataValue', metadata(id('root'))),
          {
            type: 'IfStatement',
            test: unary('!', call(id('isRecordValue'), id('metadataValue'))),
            consequent: expression(call(id('fail'), text('fs-safe package identity is invalid'))),
            alternate: null,
          },
          variable('metadata', id('metadataValue')),
          reject(
            call(
              id('any'),
              binary('!==', member(id('metadata'), 'name'), text('@openclaw/fs-safe')),
              binary('!==', member(id('metadata'), 'version'), id('fsSafeVersion')),
            ),
            'fs-safe package identity is invalid',
          ),
          returned(id('root')),
        ],
      ) ||
      !functionMatches(
        functions.get('resolveFsSafeNativePackageRoot'),
        ['root', 'nativeTarget'],
        [
          variable('name', binary('+', text('@openclaw/fs-safe-'), id('nativeTarget'))),
          variable(
            'packageRequire',
            call(id('createRequire'), call(member(id('path'), 'join'), id('root'), text('dist'), text('native.js'))),
          ),
          variable('entry', call(id('realpathSync'), call(member(id('packageRequire'), 'resolve'), id('name')))),
          variable('nativeRoot', call(member(id('path'), 'dirname'), id('entry'))),
          variable('metadataValue', metadata(id('nativeRoot'))),
          {
            type: 'IfStatement',
            test: unary('!', call(id('isRecordValue'), id('metadataValue'))),
            consequent: expression(call(id('fail'), text('fs-safe native package identity is invalid'))),
            alternate: null,
          },
          variable('metadata', id('metadataValue')),
          reject(
            call(
              id('any'),
              binary('!==', member(id('metadata'), 'name'), id('name')),
              binary('!==', member(id('metadata'), 'version'), id('fsSafeVersion')),
              binary('!==', member(id('metadata'), 'main'), text('fs-safe-native.node')),
            ),
            'fs-safe native package identity is invalid',
          ),
          reject(
            binary('!==', id('entry'), call(member(id('path'), 'join'), id('nativeRoot'), text('fs-safe-native.node'))),
            'fs-safe native entry is invalid',
          ),
          returned(id('nativeRoot')),
        ],
      ) ||
      !functionMatches(
        functions.get('matchesAttestedNativeBinding'),
        ['binding', 'packageStillAttested'],
        [
          {
            type: 'IfStatement',
            test: logical('||', unary('!', id('packageStillAttested')), unary('!', id('binding'))),
            consequent: returned({ type: 'BooleanLiteral', value: false }),
            alternate: null,
          },
          variable('nativeRoot', call(id('resolveFsSafeNativePackageRoot'), root, target)),
          returned(
            binary(
              '===',
              id('binding'),
              call(
                id('moduleRequire'),
                call(member(id('path'), 'join'), id('nativeRoot'), text('fs-safe-native.node')),
              ),
            ),
          ),
        ],
      )
    )
      return allowed;

    const windowsCache = windowsRecipe
      ? matchPinnedWindowsRecipe(windowsRecipe, declarations, qualificationReferences)
      : null;

    if (
      (windowsRecipe
        ? windowsCache === null
        : !functionMatches(functions.get('fsSafePackageTreeHash'), ['root', 'nativeTarget'], treeHashBody)) ||
      !functionMatches(functions.get('readFsSafePackageFile'), ['root', 'relative'], readerBody) ||
      !matches(
        constants.get('fsSafePackageMaxBytes'),
        variable(
          'fsSafePackageMaxBytes',
          binary('*', binary('*', { type: 'NumericLiteral', value: 64 }, { type: 'NumericLiteral', value: 1024 }), {
            type: 'NumericLiteral',
            value: 1024,
          }),
        ),
      )
    )
      return allowed;
    // Pin the finite supported platform table; the libc selector is a boolean
    // converted to 0/1, so it cannot introduce a foreign native package suffix.
    const targetFn = functions.get('fsSafeNativeTarget');

    if (
      !functionMatches(
        targetFn,
        [],
        [
          variable('reportValue', {
            type: 'ConditionalExpression',
            test: binary('===', member(id('process'), 'platform'), text('linux')),
            consequent: {
              type: 'OptionalCallExpression',
              optional: true,
              arguments: [],
              callee: {
                type: 'OptionalMemberExpression',
                computed: false,
                optional: true,
                object: member(id('process'), 'report'),
                property: id('getReport'),
              },
            },
            alternate: id('undefined'),
          }),
          variable('glibcVersionRuntime', {
            type: 'ConditionalExpression',
            test: logical(
              '&&',
              call(id('isRecordValue'), id('reportValue')),
              call(id('isRecordValue'), member(id('reportValue'), 'header')),
            ),
            consequent: member(member(id('reportValue'), 'header'), 'glibcVersionRuntime'),
            alternate: id('undefined'),
          }),
          variable('libc', {
            type: 'MemberExpression',
            computed: true,
            object: { type: 'ArrayExpression', elements: [text('musl'), text('gnu')] },
            property: call(id('Number'), call(id('Boolean'), id('glibcVersionRuntime'))),
          }),

          variable('targets', {
            type: 'ObjectExpression',
            properties: [
              { type: 'ObjectProperty', computed: false, key: text('win32-x64'), value: text('win32-x64-msvc') },
              {
                type: 'ObjectProperty',
                computed: false,
                key: text('linux-x64'),
                value: binary('+', text('linux-x64-'), id('libc')),
              },
              {
                type: 'ObjectProperty',
                computed: false,
                key: text('linux-arm64'),
                value: binary('+', text('linux-arm64-'), id('libc')),
              },
            ],
          }),
          variable('target', {
            type: 'MemberExpression',
            computed: true,
            object: id('targets'),
            property: binary(
              '+',
              binary('+', member(id('process'), 'platform'), text('-')),
              member(id('process'), 'arch'),
            ),
          }),
          reject(unary('!', id('target')), 'fs-safe native target is unsupported'),
          returned(id('target')),
        ],
      )
    )
      return allowed;

    for (const [name, platform, methods] of [
      ['loadLinuxNativeBinding', 'linux', ['cloneFileExclusive', 'renameNoReplace', 'renameReplace']],
      [
        'loadWindowsNativeBinding',
        'win32',
        ['renameNoReplace', 'renameReplace', 'openBeneath', 'mkdirBeneath', 'fstatIdentity', 'sha256File'],
      ],
    ] as const) {
      if (name === 'loadWindowsNativeBinding' && windowsCache) {
        for (const load of windowsCache.loads) allowed.add(load);
        continue;
      }

      const fn = functions.get(name);
      const still = id('packageStillAttested');

      if (
        !functionMatches(
          fn,
          [],
          [
            {
              type: 'IfStatement',
              test: logical(
                '||',
                unary('!', call(id('fsSafePackageAttested'))),
                binary('!==', member(id('process'), 'platform'), text(platform)),
              ),
              consequent: returned(id('undefined')),
              alternate: null,
            },
            variable(
              'requiredNativeModule',
              call(id('moduleRequire'), call(member(id('path'), 'join'), root, text('dist'), text('native.js'))),
            ),
            variable('linuxGetterValue', {
              type: 'ConditionalExpression',
              test: call(id('isRecordValue'), id('requiredNativeModule')),
              consequent: member(id('requiredNativeModule'), 'getNativeBinding'),
              alternate: id('undefined'),
            }),
            variable('isLinuxGetter', {
              type: 'ArrowFunctionExpression',
              async: false,
              params: [id('value')],
              body: call(id('isFunctionValue'), id('value')),
            }),
            variable('binding', {
              type: 'ConditionalExpression',
              test: call(id('isLinuxGetter'), id('linuxGetterValue')),
              consequent: call(id('linuxGetterValue')),
              alternate: id('undefined'),
            }),
            variable('expected', digest),
            variable(
              'packageStillAttested',
              logical('&&', binary('!==', id('expected'), id('undefined')), binary('===', treeHash, id('expected'))),
            ),
            variable(
              'available',
              call(
                id('all'),
                ...(platform === 'linux' ? [binary('===', member(id('process'), 'platform'), text('linux'))] : []),
                still,
                call(id('matchesAttestedNativeBinding'), id('binding'), still),
                ...methods.map((method) =>
                  call(id('isFunctionValue'), {
                    type: 'OptionalMemberExpression',
                    optional: true,
                    computed: false,
                    object: id('binding'),
                    property: id(method),
                  }),
                ),
              ),
            ),
            returned({
              type: 'MemberExpression',
              computed: true,
              object: { type: 'ArrayExpression', elements: [id('undefined'), id('binding')] },
              property: call(id('Number'), id('available')),
            }),
          ],
        )
      )
        return new Set();
      const load = erased(initializer(fn, 1));

      if (isCallExpression(load)) allowed.add(load);
    }

    const resolution = erased(initializer(functions.get('resolveFsSafeNativePackageRoot'), 2));
    const deferredResolution = erased(initializer(functions.get('resolveFsSafeNativePackageRootAsync'), 2));
    const identity = functions.get('matchesAttestedNativeBinding')?.body.body[2];

    const firstArgument: unknown =
      object(resolution) && Array.isArray(resolution.arguments) ? resolution.arguments[0] : undefined;

    const deferredFirstArgument: unknown =
      object(deferredResolution) && Array.isArray(deferredResolution.arguments)
        ? deferredResolution.arguments[0]
        : undefined;

    if (isCallExpression(firstArgument)) allowed.add(firstArgument);

    if (isCallExpression(deferredFirstArgument)) allowed.add(deferredFirstArgument);

    if (
      identity?.type === 'ReturnStatement' &&
      identity.argument?.type === 'BinaryExpression' &&
      identity.argument.right.type === 'CallExpression'
    )
      allowed.add(identity.argument.right);

    // tsuka-async G6: the deferred qualification cores hold the same module-identity
    // loads as the pinned sync loaders. Admit each call only in its exact pinned
    // shape, so a mutated argument stays unsealed exactly like the sync loaders.
    const pinnedLinuxLoad = functions.get('loadLinuxNativeBindingAttestation');
    const pinnedIdentity = functions.get('matchesAttestedNativeBindingAsync');
    const pinnedWindowsLoad = functions.get('attestWindowsCandidateAsync');

    if (!pinnedLinuxLoad || !pinnedIdentity || !pinnedWindowsLoad) return new Set();

    if (
      !matches(
        erased(pinnedLinuxLoad.body.body[0]),
        variable(
          'requiredNativeModule',
          call(id('moduleRequire'), call(member(id('path'), 'join'), id('root'), text('dist'), text('native.js'))),
        ),
      ) ||
      !matches(
        erased(pinnedIdentity.body.body[2]),
        returned(
          binary(
            '===',
            id('binding'),
            call(id('moduleRequire'), call(member(id('path'), 'join'), id('nativeRoot'), text('fs-safe-native.node'))),
          ),
        ),
      )
    )
      return new Set();

    type PinnedDeclaration = { declarations: { init: CallExpression }[] };

    // SAFETY: the recipe-pinned shape check above (matches variable('requiredNativeModule', call(moduleRequire, ...))) established the declaration shape on body[0].
    const linuxDeclaration = (pinnedLinuxLoad.body.body[0] as PinnedDeclaration).declarations[0];

    if (linuxDeclaration) allowed.add(linuxDeclaration.init);
    // SAFETY: the recipe-pinned shape check above (matches returned(binary('===', binding, call(moduleRequire, ...)))) established the return shape on body[2].
    const identityRight = (pinnedIdentity.body.body[2] as { argument: { right: CallExpression } }).argument.right;
    allowed.add(identityRight);

    // The Windows deferred core is pinned whole by the recipe above; its loads follow it.
    for (const load of collectLoaderCalls(pinnedWindowsLoad)) allowed.add(load);

    if (!hasClosedBoundaryReferences(functions, constants, callReferences, windowsCache)) return new Set();

    return allowed;
  };

  return { observe, finish };
}
