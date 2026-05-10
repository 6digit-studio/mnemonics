export type Mnemonic = {
  name: string;
  expression: string;
  summary?: string;
  description?: string;
  type?: string;
  returnType?: string;
};

export type MnemonicPreview = Pick<Mnemonic, 'name' | 'summary' | 'type'>;

export type Env = Readonly<Record<string, unknown>>;

export interface MnemonicSource {
  get(
    name: string,
  ): Mnemonic | undefined | Promise<Mnemonic | undefined>;
  list?(): Iterable<MnemonicPreview> | Promise<Iterable<MnemonicPreview>>;
}

export type EvalResult = {
  name: string;
  value: unknown;
  contextRead: string[];
  mnemonicDeps: string[];
};

export type MnemonicReference = {
  readonly __kind: 'MnemonicReference';
  readonly name: string;
  readonly capturedEnv: Env;
};

export const REFERENCE_KIND = 'MnemonicReference' as const;

export const createRef = (
  name: string,
  capturedEnv: Env,
): MnemonicReference => ({
  __kind: REFERENCE_KIND,
  name,
  capturedEnv,
});

export const isMnemonicReference = (v: unknown): v is MnemonicReference =>
  typeof v === 'object' &&
  v !== null &&
  (v as { __kind?: unknown }).__kind === REFERENCE_KIND;

export type Resolution =
  | { resolved: true; value: unknown }
  | { resolved: false };

export const PASS: Resolution = { resolved: false };
export const resolved = (value: unknown): Resolution => ({
  resolved: true,
  value,
});

export type ResolverContext = {
  name: string;
  baseEnv: Env;
  chain: readonly string[];
  depth: number;
  source: MnemonicSource;
  recurse: (mnemonicName: string) => Promise<EvalResult>;
};

export type Resolver = (
  ctx: ResolverContext,
) => Resolution | Promise<Resolution>;

export type Analysis = {
  reads: string[];
  calls: string[];
  propertyKeys: string[];
};

export class MnemonicError extends Error {
  readonly chain: readonly string[];
  constructor(message: string, chain: readonly string[]) {
    super(message);
    this.name = 'MnemonicError';
    this.chain = chain;
  }
}

export class MnemonicNotFoundError extends MnemonicError {
  constructor(name: string, chain: readonly string[]) {
    super(`mnemonic not found: ${name} (chain: ${chain.join(' -> ')})`, chain);
    this.name = 'MnemonicNotFoundError';
  }
}

export class CycleError extends MnemonicError {
  constructor(chain: readonly string[]) {
    super(`cyclic dependency: ${chain.join(' -> ')}`, chain);
    this.name = 'CycleError';
  }
}

export class MaxDepthError extends MnemonicError {
  constructor(maxDepth: number, chain: readonly string[]) {
    super(`max depth ${maxDepth} exceeded (chain: ${chain.join(' -> ')})`, chain);
    this.name = 'MaxDepthError';
  }
}

export class ExpressionError extends MnemonicError {
  readonly expression: string;
  override readonly cause: Error;
  constructor(name: string, expression: string, cause: Error, chain: readonly string[]) {
    super(`${name}: ${cause.message} (chain: ${chain.join(' -> ')})`, chain);
    this.name = 'ExpressionError';
    this.expression = expression;
    this.cause = cause;
  }
}

export class ResolverError extends MnemonicError {
  readonly resolvedName: string;
  readonly mnemonicName: string;
  override readonly cause: Error;
  constructor(
    resolvedName: string,
    mnemonicName: string,
    cause: Error,
    chain: readonly string[],
  ) {
    super(
      `resolver failed on '${resolvedName}' in ${mnemonicName}: ${cause.message} (chain: ${chain.join(' -> ')})`,
      chain,
    );
    this.name = 'ResolverError';
    this.resolvedName = resolvedName;
    this.mnemonicName = mnemonicName;
    this.cause = cause;
  }
}
