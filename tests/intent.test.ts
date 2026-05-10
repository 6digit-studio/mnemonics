import { describe, it, expect } from 'bun:test';
import { MnemonicEvaluator } from '../src/eval.ts';
import {
  isMnemonicReference,
  PASS,
  resolved,
  ResolverError,
} from '../src/types.ts';
import type {
  Mnemonic,
  MnemonicPreview,
  MnemonicReference,
  MnemonicSource,
  Resolver,
} from '../src/types.ts';

/**
 * INTENT TESTS — the executable spec for layers above the kernel.
 *
 * Every test in this file is marked `.skip` until the corresponding layer
 * lands. The point is to encode what we want before we build it. Reading this
 * file should tell you what each layer's brutal invariants look like in
 * concrete behavior.
 *
 * Layers:
 *   L1  vocabulary
 *   L2  programmable resolver
 *   L3  with(...) shadowing
 *   L4  async resolvers
 *   L5  ref() quotation
 *
 * As we land each layer, remove `.skip` and adjust as needed.
 */

class MapSource implements MnemonicSource {
  private map = new Map<string, Mnemonic>();
  add(m: Mnemonic): this {
    this.map.set(m.name, m);
    return this;
  }
  get(name: string): Mnemonic | undefined {
    return this.map.get(name);
  }
  *list(): IterableIterator<MnemonicPreview> {
    for (const m of this.map.values()) {
      const preview: MnemonicPreview = { name: m.name };
      if (m.summary !== undefined) preview.summary = m.summary;
      if (m.type !== undefined) preview.type = m.type;
      yield preview;
    }
  }
}

const make = (...ms: Mnemonic[]): MapSource => {
  const s = new MapSource();
  for (const m of ms) s.add(m);
  return s;
};

// ─────────────────────────────────────────────────────────────────────────────
// L1 — Vocabulary

describe('L1 — vocabulary: progressive disclosure', () => {
  it('Mnemonic carries summary, description, type, and returnType fields', () => {
    const m: Mnemonic = {
      name: 'cheap',
      summary: 'price under 100',
      description: 'A heuristic for budget-tier items.',
      type: 'predicate',
      returnType: 'boolean',
      expression: 'price < 100',
    };
    expect(m.summary).toBe('price under 100');
    expect(m.description?.length).toBeGreaterThan(0);
    expect(m.type).toBe('predicate');
    expect(m.returnType).toBe('boolean');
  });

  it('MnemonicSource.list() yields name+summary previews without expressions', () => {
    const src = make(
      {
        name: 'cheap',
        summary: 'price under 100',
        expression: 'price < 100',
      },
      {
        name: 'available',
        summary: 'in stock and cheap',
        expression: 'cheap && stock > 0',
      },
    );
    const previews = [...src.list()];
    expect(previews).toHaveLength(2);
    for (const p of previews) {
      expect(p).not.toHaveProperty('expression');
      expect(p).not.toHaveProperty('description');
      expect(p).toHaveProperty('name');
    }
    const names = previews.map((p) => p.name).sort();
    expect(names).toEqual(['available', 'cheap']);
    const summaries = previews.map((p) => p.summary).sort();
    expect(summaries).toEqual(['in stock and cheap', 'price under 100']);
  });

  it('preview includes type when present and omits it when absent', () => {
    const src = make(
      {
        name: 'cheap',
        type: 'predicate',
        expression: 'price < 100',
      },
      { name: 'plain', expression: 'true' },
    );
    const map = new Map<string, MnemonicPreview>();
    for (const p of src.list()) map.set(p.name, p);
    expect(map.get('cheap')?.type).toBe('predicate');
    expect(map.get('plain')).toEqual({ name: 'plain' });
    expect(map.get('plain')).not.toHaveProperty('type');
  });

  it('every name in list() is get()-able', () => {
    const src = make(
      { name: 'cheap', summary: 'p<100', expression: 'price < 100' },
      { name: 'rare', summary: 'stock<5', expression: 'stock < 5' },
    );
    for (const preview of src.list()) {
      const full = src.get(preview.name);
      expect(full).toBeDefined();
      expect(full?.expression).toBeDefined();
    }
  });

  it('summary and description do not influence evaluation', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'cheap',
        summary: 'this string should be ignored',
        description: 'so should this one',
        expression: 'price < 100',
      }),
    });
    const r = await ev.evaluate('cheap', { price: 50 });
    expect(r.value).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// L2 — Programmable resolver

describe('L2 — programmable resolver', () => {
  it('a resolver can intercept a name and return a value, short-circuiting recursion', async () => {
    const sourceCalls: string[] = [];
    const wrapped: MnemonicSource = {
      get(n: string) {
        sourceCalls.push(n);
        if (n === 'available')
          return { name: 'available', expression: 'cheap && stock > 0' };
        if (n === 'cheap') return { name: 'cheap', expression: 'price < 100' };
        return undefined;
      },
    };
    const intercept: Resolver = ({ name }) =>
      name === 'cheap' ? resolved(true) : PASS;

    const ev = new MnemonicEvaluator({
      source: wrapped,
      resolvers: [intercept],
    });
    const r = await ev.evaluate('available', { stock: 5 });
    expect(r.value).toBe(true);
    expect(sourceCalls).not.toContain('cheap');
  });

  it('returning PASS from a resolver advances to the next stage', async () => {
    const log: string[] = [];
    const skip: Resolver = ({ name }) => {
      log.push(`skip:${name}`);
      return PASS;
    };
    const provide: Resolver = ({ name }) => {
      log.push(`provide:${name}`);
      return name === 'x' ? resolved(42) : PASS;
    };
    const ev = new MnemonicEvaluator({
      source: make({ name: 'm', expression: 'x' }),
      resolvers: [skip, provide],
    });
    const r = await ev.evaluate('m', {});
    expect(r.value).toBe(42);
    expect(log).toEqual(['skip:x', 'provide:x']);
  });

  it('chain order is deterministic — first match wins', async () => {
    const first: Resolver = ({ name }) =>
      name === 'x' ? resolved('first') : PASS;
    const second: Resolver = ({ name }) =>
      name === 'x' ? resolved('second') : PASS;
    const ev = new MnemonicEvaluator({
      source: make({ name: 'm', expression: 'x' }),
      resolvers: [first, second],
    });
    const r = await ev.evaluate('m', {});
    expect(r.value).toBe('first');
  });

  it('env still wins over the resolver chain (kernel invariant preserved)', async () => {
    const intercept: Resolver = ({ name }) =>
      name === 'x' ? resolved('from-resolver') : PASS;
    const ev = new MnemonicEvaluator({
      source: make({ name: 'm', expression: 'x' }),
      resolvers: [intercept],
    });
    const r = await ev.evaluate('m', { x: 'from-env' });
    expect(r.value).toBe('from-env');
  });

  it('mnemonic recursion is the default last stage', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'inner', expression: '21 * 2' },
        { name: 'outer', expression: 'inner' },
      ),
    });
    const r = await ev.evaluate('outer', {});
    expect(r.value).toBe(42);
    expect(r.mnemonicDeps).toEqual(['inner']);
  });

  it('a resolver that throws is wrapped in ResolverError with chain', async () => {
    const boom: Resolver = ({ name }) => {
      if (name === 'kaboom') throw new Error('crash');
      return PASS;
    };
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'leaf', expression: 'kaboom' },
        { name: 'top', expression: 'leaf' },
      ),
      resolvers: [boom],
    });
    try {
      await ev.evaluate('top', {});
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ResolverError);
      const err = e as ResolverError;
      expect(err.resolvedName).toBe('kaboom');
      expect(err.mnemonicName).toBe('leaf');
      expect(err.chain).toEqual(['top', 'leaf']);
      expect(err.cause.message).toBe('crash');
    }
  });

  it('a resolver can recurse into a mnemonic via ctx.recurse', async () => {
    const indirect: Resolver = async ({ name, recurse }) => {
      if (name === 'alias_for_inner') {
        const r = await recurse('inner');
        return resolved(r.value);
      }
      return PASS;
    };
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'inner', expression: 'x * 2' },
        { name: 'top', expression: 'alias_for_inner + 1' },
      ),
      resolvers: [indirect],
    });
    const r = await ev.evaluate('top', { x: 5 });
    expect(r.value).toBe(11);
    expect(r.mnemonicDeps).toContain('inner');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// L3 — with(...) shadowing

describe('L3 — with(...) shadowing', () => {
  it('with(name: value, body) shadows `name` for body\u2019s eval', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'echo', expression: 'msg' },
        { name: 'caller', expression: 'with(msg: "hello", echo)' },
      ),
    });
    const r = await ev.evaluate('caller', {});
    expect(r.value).toBe('hello');
  });

  it('outer binding is restored after the with block', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'echo', expression: 'msg' },
        { name: 'pair', expression: '[with(msg: "inner", echo), echo]' },
      ),
    });
    const r = await ev.evaluate('pair', { msg: 'outer' });
    expect(r.value).toEqual(['inner', 'outer']);
  });

  it('with blocks compose; nested shadowings layer', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'echo', expression: '{ a: a, b: b }' },
        { name: 'nested', expression: 'with(a: 1, with(b: 2, echo))' },
      ),
    });
    const r = await ev.evaluate('nested', {});
    expect(r.value).toEqual({ a: 1, b: 2 });
  });

  it('multiple bindings in a single with()', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'echo', expression: '{ a: a, b: b, c: c }' },
        {
          name: 'caller',
          expression: 'with(a: 1, b: 2, c: 3, echo)',
        },
      ),
    });
    const r = await ev.evaluate('caller', {});
    expect(r.value).toEqual({ a: 1, b: 2, c: 3 });
  });

  it('with does not appear in calls or property keys after transform', async () => {
    const sourceCalls: string[] = [];
    const wrapped: MnemonicSource = {
      get(name: string) {
        sourceCalls.push(name);
        if (name === 'caller')
          return { name, expression: 'with(msg: "hi", echo)' };
        if (name === 'echo') return { name, expression: 'msg' };
        return undefined;
      },
    };
    const ev = new MnemonicEvaluator({ source: wrapped });
    await ev.evaluate('caller', {});
    expect(sourceCalls).not.toContain('with');
    expect(sourceCalls).not.toContain('msg');
  });

  it('with shadowing extends env for recursive mnemonic resolution', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'reads_x', expression: 'x * 2' },
        { name: 'top', expression: 'with(x: 21, reads_x)' },
      ),
    });
    const r = await ev.evaluate('top', {});
    expect(r.value).toBe(42);
    expect(r.mnemonicDeps).toContain('reads_x');
  });

  it('binding values are evaluated in the env at the with(), not in extended env', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'top',
        expression: 'with(a: x, [a, x])',
      }),
    });
    const r = await ev.evaluate('top', { x: 5 });
    expect(r.value).toEqual([5, 5]);
  });

  it('contextRead from inside with body is included transitively', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'top',
        expression: 'with(a: 1, [a, outer])',
      }),
    });
    const r = await ev.evaluate('top', { outer: 'hi' });
    expect(r.value).toEqual([1, 'hi']);
    expect(r.contextRead).toContain('outer');
    expect(r.contextRead).not.toContain('a');
  });

  it('malformed with() (no body) fails with ExpressionError naming the mnemonic', async () => {
    const ev = new MnemonicEvaluator({
      source: make({ name: 'bad', expression: 'with(a: 1)' }),
    });
    try {
      await ev.evaluate('bad', {});
      throw new Error('should have thrown');
    } catch (e) {
      expect((e as Error).message).toMatch(/with\(\)/);
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// L4 — Async resolvers

describe('L4 — async resolvers', () => {
  it('an async resolver can bind a name to a fetched value', async () => {
    let fetchCalled = false;
    const fetchWeather: Resolver = async ({ name }) => {
      if (name === 'weather') {
        fetchCalled = true;
        return resolved({ temp: 72, conditions: 'sunny' });
      }
      return PASS;
    };
    const ev = new MnemonicEvaluator({
      source: make({ name: 'is_warm', expression: 'weather.temp > 70' }),
      resolvers: [fetchWeather],
    });
    const r = await ev.evaluate('is_warm', {});
    expect(fetchCalled).toBe(true);
    expect(r.value).toBe(true);
  });

  it('independent async resolutions run in parallel', async () => {
    const order: string[] = [];
    const slow = (label: string, ms: number, value: number): Resolver => {
      return async ({ name }) => {
        if (name !== label) return PASS;
        order.push(`start:${label}`);
        await new Promise((res) => setTimeout(res, ms));
        order.push(`end:${label}`);
        return resolved(value);
      };
    };

    const ev = new MnemonicEvaluator({
      source: make({ name: 'sum', expression: 'a + b' }),
      resolvers: [slow('a', 50, 10), slow('b', 50, 20)],
    });
    const t0 = Date.now();
    const r = await ev.evaluate('sum', {});
    const elapsed = Date.now() - t0;

    expect(r.value).toBe(30);
    // Both started before either ended → parallel
    const startA = order.indexOf('start:a');
    const startB = order.indexOf('start:b');
    const endA = order.indexOf('end:a');
    const endB = order.indexOf('end:b');
    expect(startA).toBeLessThan(endB);
    expect(startB).toBeLessThan(endA);
    // ~50ms (parallel) not ~100ms (sequential)
    expect(elapsed).toBeLessThan(95);
  });

  it('async errors carry the chain AND the failing resolver name', async () => {
    const flaky: Resolver = async ({ name }) => {
      if (name === 'flaky_call') {
        throw new Error('network down');
      }
      return PASS;
    };
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'depends_on_flaky', expression: 'flaky_call.value > 0' },
        { name: 'top', expression: 'depends_on_flaky' },
      ),
      resolvers: [flaky],
    });
    try {
      await ev.evaluate('top', {});
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ResolverError);
      const err = e as ResolverError;
      expect(err.resolvedName).toBe('flaky_call');
      expect(err.mnemonicName).toBe('depends_on_flaky');
      expect(err.chain).toEqual(['top', 'depends_on_flaky']);
      expect(err.cause.message).toBe('network down');
    }
  });

  it('an async MnemonicSource is awaited', async () => {
    let getCalls = 0;
    const asyncSource: MnemonicSource = {
      async get(name: string) {
        getCalls++;
        await new Promise((res) => setTimeout(res, 5));
        if (name === 'cheap')
          return { name, expression: 'price < 100' };
        if (name === 'available')
          return { name, expression: 'cheap && stock > 0' };
        return undefined;
      },
    };
    const ev = new MnemonicEvaluator({ source: asyncSource });
    const r = await ev.evaluate('available', { price: 50, stock: 3 });
    expect(r.value).toBe(true);
    expect(getCalls).toBeGreaterThan(0);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// L5 — ref() quotation

describe('L5 — ref() quotation', () => {
  it('ref("name") returns a deferred reference that does not run the mnemonic', async () => {
    let bodyEvaluated = false;
    const wrapped: MnemonicSource = {
      get(name: string) {
        if (name === 'top')
          return { name, expression: 'ref("dangerous")' };
        if (name === 'dangerous') {
          // If this expression were evaluated, it would throw because
          // `crash` is undefined and we then access .x on it.
          // ref() must NOT trigger that evaluation.
          bodyEvaluated = true;
          return { name, expression: 'crash.x' };
        }
        return undefined;
      },
    };
    const ev = new MnemonicEvaluator({ source: wrapped });
    const r = await ev.evaluate('top', {});
    expect(isMnemonicReference(r.value)).toBe(true);
    const ref = r.value as MnemonicReference;
    expect(ref.name).toBe('dangerous');
    expect(bodyEvaluated).toBe(false);
  });

  it('a reference captures the env at the call site', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'top',
        expression: 'with(msg: "captured", ref("inner"))',
      }),
    });
    const r = await ev.evaluate('top', { msg: 'outer' });
    expect(isMnemonicReference(r.value)).toBe(true);
    const ref = r.value as MnemonicReference;
    expect(ref.capturedEnv['msg']).toBe('captured');
  });

  it('a reference can be run later via evaluator.run()', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'echo', expression: 'msg' },
        {
          name: 'top',
          expression: 'with(msg: "captured-msg", ref("echo"))',
        },
      ),
    });
    const first = await ev.evaluate('top', { msg: 'outer' });
    expect(isMnemonicReference(first.value)).toBe(true);
    const ref = first.value as MnemonicReference;
    const result = await ev.run(ref);
    expect(result.value).toBe('captured-msg');
  });

  it('provided env in run() overrides captured env', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'echo', expression: 'msg' },
        {
          name: 'top',
          expression: 'with(msg: "captured", ref("echo"))',
        },
      ),
    });
    const first = await ev.evaluate('top', {});
    const ref = first.value as MnemonicReference;
    const overridden = await ev.run(ref, { msg: 'overridden' });
    expect(overridden.value).toBe('overridden');
  });

  it('arrays of refs and objects with refs are first-class', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: '1' },
        { name: 'b', expression: '2' },
        {
          name: 'pair',
          expression: '[ref("a"), ref("b")]',
        },
        {
          name: 'object',
          expression: '{ first: ref("a"), second: ref("b") }',
        },
      ),
    });
    const arr = await ev.evaluate('pair', {});
    expect(Array.isArray(arr.value)).toBe(true);
    const arrVal = arr.value as MnemonicReference[];
    expect(arrVal).toHaveLength(2);
    expect(isMnemonicReference(arrVal[0])).toBe(true);
    expect(arrVal[0]?.name).toBe('a');

    const obj = await ev.evaluate('object', {});
    const objVal = obj.value as Record<string, MnemonicReference>;
    expect(isMnemonicReference(objVal['first'])).toBe(true);
    expect(objVal['second']?.name).toBe('b');
  });

  it('ref() works for any mnemonic, regardless of return type', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'pred', expression: 'price < 100' },
        { name: 'mut', expression: '{ ...world, ok: true }' },
        { name: 'str', expression: '"hello"' },
        {
          name: 'all_three',
          expression: '[ref("pred"), ref("mut"), ref("str")]',
        },
      ),
    });
    const refs = (await ev.evaluate('all_three', {})).value as MnemonicReference[];
    expect(refs.map((r) => r.name)).toEqual(['pred', 'mut', 'str']);

    expect((await ev.run(refs[0]!, { price: 50 })).value).toBe(true);
    expect((await ev.run(refs[1]!, { world: { hp: 10 } })).value).toEqual({
      hp: 10,
      ok: true,
    });
    expect((await ev.run(refs[2]!, {})).value).toBe('hello');
  });

  it('ref does not appear in contextRead', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: '1' },
        { name: 'top', expression: '[ref("a"), x]' },
      ),
    });
    const r = await ev.evaluate('top', { x: 'real-context' });
    expect(r.contextRead).toEqual(['x']);
    expect(r.contextRead).not.toContain('ref');
  });
});
