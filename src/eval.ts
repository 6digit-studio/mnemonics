import { compile } from 'subscript/justin';
import type { AST } from 'subscript';
import { analyze, parseExpression } from './analyze.js';
import {
  CycleError,
  createRef,
  ExpressionError,
  MaxDepthError,
  MnemonicNotFoundError,
  PASS,
  ResolverError,
  resolved,
} from './types.js';
import type {
  Env,
  EvalResult,
  MnemonicReference,
  MnemonicSource,
  Resolver,
  ResolverContext,
} from './types.js';

export type EvaluatorConfig = {
  source: MnemonicSource;
  maxDepth?: number;
  resolvers?: Resolver[];
};

type Ctx = {
  source: MnemonicSource;
  maxDepth: number;
  resolvers: Resolver[];
};

const PLACEHOLDER_PREFIX = '$$with$$';

const mnemonicResolver: Resolver = async ({ name, source, recurse }) => {
  const m = await source.get(name);
  if (!m) return PASS;
  const r = await recurse(name);
  return resolved(r.value);
};

export class MnemonicEvaluator {
  private readonly ctx: Ctx;

  constructor(config: EvaluatorConfig) {
    this.ctx = {
      source: config.source,
      maxDepth: config.maxDepth ?? 32,
      resolvers: [...(config.resolvers ?? []), mnemonicResolver],
    };
  }

  async evaluate(name: string, env: Env = {}): Promise<EvalResult> {
    return evaluateName(this.ctx, name, env, [], 0);
  }

  async run(
    reference: MnemonicReference,
    env: Env = {},
  ): Promise<EvalResult> {
    return evaluateName(
      this.ctx,
      reference.name,
      { ...reference.capturedEnv, ...env },
      [],
      0,
    );
  }
}

async function evaluateName(
  ctx: Ctx,
  name: string,
  baseEnv: Env,
  parentChain: readonly string[],
  depth: number,
): Promise<EvalResult> {
  const chain = [...parentChain, name];

  if (parentChain.includes(name)) {
    throw new CycleError(chain);
  }
  if (depth > ctx.maxDepth) {
    throw new MaxDepthError(ctx.maxDepth, chain);
  }

  const mnemonic = await ctx.source.get(name);
  if (!mnemonic) {
    throw new MnemonicNotFoundError(name, chain);
  }

  let ast;
  try {
    ast = parseExpression(mnemonic.expression);
  } catch (err) {
    throw new ExpressionError(
      name,
      mnemonic.expression,
      err instanceof Error ? err : new Error(String(err)),
      chain,
    );
  }

  return evaluateAST(
    ctx,
    ast,
    baseEnv,
    mnemonic.expression,
    chain,
    depth,
    name,
  );
}

async function evaluateAST(
  ctx: Ctx,
  ast: AST,
  baseEnv: Env,
  expression: string,
  chain: readonly string[],
  depth: number,
  mnemonicName: string,
): Promise<EvalResult> {
  const substitutions = new Map<string, unknown>();
  const subWithReads = new Set<string>();
  const subWithDeps = new Set<string>();
  let counter = 0;

  const transform = async (node: AST, env: Env): Promise<AST> => {
    if (typeof node === 'string') return node;
    if (!Array.isArray(node) || node.length === 0) return node;
    const head = node[0];
    if (head === null || head === undefined) return node;

    if (head === '()' && node[1] === 'with') {
      const result = await evalWithBody(node[2] as AST, env);
      const placeholder = `${PLACEHOLDER_PREFIX}${counter++}`;
      substitutions.set(placeholder, result.value);
      for (const r of result.contextRead) subWithReads.add(r);
      for (const d of result.mnemonicDeps) subWithDeps.add(d);
      return placeholder;
    }

    const out: AST = [head] as AST;
    for (let i = 1; i < node.length; i++) {
      const child = node[i];
      (out as unknown[]).push(
        child === null || child === undefined
          ? child
          : await transform(child as AST, env),
      );
    }
    return out;
  };

  const evalWithBody = async (
    argsNode: AST,
    env: Env,
  ): Promise<EvalResult> => {
    const items: AST[] =
      Array.isArray(argsNode) && argsNode[0] === ','
        ? (argsNode.slice(1) as AST[])
        : [argsNode];

    if (items.length < 2) {
      throw new ExpressionError(
        mnemonicName,
        expression,
        new Error(
          `with() requires at least one binding and a body; got ${items.length} item(s)`,
        ),
        chain,
      );
    }

    const bindings = items.slice(0, -1);
    const body = items[items.length - 1]!;

    let extEnv: Env = env;
    const aggReads = new Set<string>();
    const aggDeps = new Set<string>();

    for (const b of bindings) {
      if (!Array.isArray(b) || b[0] !== ':') {
        throw new ExpressionError(
          mnemonicName,
          expression,
          new Error(
            `with(): expected 'name: value' bindings, got ${JSON.stringify(b)}`,
          ),
          chain,
        );
      }
      const bname = b[1];
      const bvalAst = b[2] as AST;
      if (typeof bname !== 'string') {
        throw new ExpressionError(
          mnemonicName,
          expression,
          new Error(
            `with(): binding name must be an identifier, got ${JSON.stringify(bname)}`,
          ),
          chain,
        );
      }
      const r = await evaluateAST(
        ctx,
        bvalAst,
        extEnv,
        expression,
        chain,
        depth,
        mnemonicName,
      );
      for (const x of r.contextRead) aggReads.add(x);
      for (const x of r.mnemonicDeps) aggDeps.add(x);
      extEnv = { ...extEnv, [bname]: r.value };
    }

    const r = await evaluateAST(
      ctx,
      body,
      extEnv,
      expression,
      chain,
      depth,
      mnemonicName,
    );
    for (const x of r.contextRead) aggReads.add(x);
    for (const x of r.mnemonicDeps) aggDeps.add(x);

    const boundNames = new Set(bindings.map((b) => (b as AST[])[1] as string));
    const filteredReads = new Set<string>();
    for (const x of aggReads) {
      if (!boundNames.has(x)) filteredReads.add(x);
    }

    return {
      name: mnemonicName,
      value: r.value,
      contextRead: [...filteredReads].sort(),
      mnemonicDeps: [...aggDeps].sort(),
    };
  };

  const tast = await transform(ast, baseEnv);
  const analysis = analyze(tast);

  const subResults: Record<string, EvalResult> = {};
  const subValues: Record<string, unknown> = {};

  const wrappedRecurse = async (n: string): Promise<EvalResult> => {
    const r = await evaluateName(ctx, n, baseEnv, chain, depth + 1);
    subResults[n] = r;
    return r;
  };

  const namePromises = analysis.reads.map(async (ref): Promise<void> => {
    if (Object.prototype.hasOwnProperty.call(baseEnv, ref)) return;
    if (substitutions.has(ref)) return;
    const rctx: ResolverContext = {
      name: ref,
      baseEnv,
      chain,
      depth,
      source: ctx.source,
      recurse: wrappedRecurse,
    };
    for (const resolver of ctx.resolvers) {
      let result;
      try {
        result = await resolver(rctx);
      } catch (err) {
        if (
          err instanceof CycleError ||
          err instanceof MaxDepthError ||
          err instanceof MnemonicNotFoundError ||
          err instanceof ExpressionError ||
          err instanceof ResolverError
        ) {
          throw err;
        }
        throw new ResolverError(
          ref,
          mnemonicName,
          err instanceof Error ? err : new Error(String(err)),
          chain,
        );
      }
      if (result.resolved) {
        subValues[ref] = result.value;
        return;
      }
    }
  });

  await Promise.all(namePromises);

  const merged: Record<string, unknown> = {
    ...baseEnv,
    ...subValues,
    ...Object.fromEntries(substitutions),
  };
  const refSnapshot: Env = { ...merged };
  const refFn = (refName: string): MnemonicReference => {
    if (typeof refName !== 'string') {
      throw new ExpressionError(
        mnemonicName,
        expression,
        new Error(
          `ref(): name must be a string, got ${typeof refName}`,
        ),
        chain,
      );
    }
    return createRef(refName, refSnapshot);
  };
  merged['ref'] = refFn;

  const reads = new Set<string>();
  const proxied = new Proxy(merged, {
    get(target, prop) {
      if (typeof prop === 'string') reads.add(prop);
      return Reflect.get(target, prop);
    },
    has(target, prop) {
      if (typeof prop === 'string') reads.add(prop);
      return Reflect.has(target, prop);
    },
  });

  let value: unknown;
  try {
    const fn = compile(tast);
    value = fn(proxied);
  } catch (err) {
    throw new ExpressionError(
      mnemonicName,
      expression,
      err instanceof Error ? err : new Error(String(err)),
      chain,
    );
  }

  const contextRead = new Set<string>();
  for (const r of reads) {
    if (Object.prototype.hasOwnProperty.call(subValues, r)) continue;
    if (substitutions.has(r)) continue;
    if (r === 'ref') continue;
    contextRead.add(r);
  }
  for (const sub of Object.values(subResults)) {
    for (const r of sub.contextRead) contextRead.add(r);
  }
  for (const r of subWithReads) contextRead.add(r);

  const mnemonicDeps = new Set<string>(Object.keys(subResults));
  for (const sub of Object.values(subResults)) {
    for (const d of sub.mnemonicDeps) mnemonicDeps.add(d);
  }
  for (const d of subWithDeps) mnemonicDeps.add(d);

  return {
    name: mnemonicName,
    value,
    contextRead: [...contextRead].sort(),
    mnemonicDeps: [...mnemonicDeps].sort(),
  };
}
