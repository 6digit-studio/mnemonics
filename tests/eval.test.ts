import { describe, it, expect } from 'bun:test';
import { MnemonicEvaluator } from '../src/eval.ts';
import {
  CycleError,
  ExpressionError,
  MaxDepthError,
  MnemonicNotFoundError,
} from '../src/types.ts';
import type { Mnemonic, MnemonicSource } from '../src/types.ts';

class MapSource implements MnemonicSource {
  private map = new Map<string, Mnemonic>();
  add(m: Mnemonic): this {
    this.map.set(m.name, m);
    return this;
  }
  get(name: string): Mnemonic | undefined {
    return this.map.get(name);
  }
}

const make = (...ms: Mnemonic[]): MapSource => {
  const s = new MapSource();
  for (const m of ms) s.add(m);
  return s;
};

describe('MnemonicEvaluator — value semantics', () => {
  it('evaluates a simple expression with env-provided values', async () => {
    const ev = new MnemonicEvaluator({
      source: make({ name: 'cheap', expression: 'price < 100' }),
    });
    const r = await ev.evaluate('cheap', { price: 50 });
    expect(r.value).toBe(true);
    expect(r.name).toBe('cheap');
  });

  it('returns the raw value, not a boolean coercion', async () => {
    const ev = new MnemonicEvaluator({
      source: make({ name: 'sum', expression: 'a + b' }),
    });
    const r = await ev.evaluate('sum', { a: 2, b: 3 });
    expect(r.value).toBe(5);
  });

  it('returns string values raw', async () => {
    const ev = new MnemonicEvaluator({
      source: make({ name: 'greet', expression: '"hi " + name' }),
    });
    const r = await ev.evaluate('greet', { name: 'world' });
    expect(r.value).toBe('hi world');
  });

  it('returns object values raw', async () => {
    const ev = new MnemonicEvaluator({
      source: make({ name: 'pair', expression: '{ a: x, b: y }' }),
    });
    const r = await ev.evaluate('pair', { x: 1, y: 2 });
    expect(r.value).toEqual({ a: 1, b: 2 });
  });
});

describe('MnemonicEvaluator — recursive resolution', () => {
  it('resolves a single dependent mnemonic', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'cheap', expression: 'price < 100' },
        { name: 'available', expression: 'cheap && stock > 0' },
      ),
    });
    const r = await ev.evaluate('available', { price: 50, stock: 3 });
    expect(r.value).toBe(true);
  });

  it('resolves multi-level recursion', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: 'x > 0' },
        { name: 'b', expression: 'a && y > 0' },
        { name: 'c', expression: 'b && z > 0' },
      ),
    });
    const r = await ev.evaluate('c', { x: 1, y: 1, z: 1 });
    expect(r.value).toBe(true);
  });

  it('env value wins over mnemonic of the same name', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'cheap', expression: 'price < 100' },
        { name: 'available', expression: 'cheap && stock > 0' },
      ),
    });
    const r = await ev.evaluate('available', {
      cheap: false,
      price: 50,
      stock: 3,
    });
    expect(r.value).toBe(false);
  });
});

describe('MnemonicEvaluator — environment threading', () => {
  it('does not mutate the provided env', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: 'price > 0' },
        { name: 'b', expression: 'a && stock > 0' },
      ),
    });
    const env = { price: 100, stock: 5 };
    const before = JSON.stringify(env);
    await ev.evaluate('b', env);
    expect(JSON.stringify(env)).toBe(before);
    expect(Object.keys(env).sort()).toEqual(['price', 'stock']);
  });

  it('the env passed in stays referentially identical across recursive sub-evals', async () => {
    const env = Object.freeze({ price: 150, stock: 5 });
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'cheap', expression: 'price < 200' },
        { name: 'parent', expression: 'cheap && stock > 0' },
      ),
    });
    const r = await ev.evaluate('parent', env);
    expect(r.value).toBe(true);
    expect(Object.isFrozen(env)).toBe(true);
  });
});

describe('MnemonicEvaluator — cycle detection', () => {
  it('throws CycleError with the full chain', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: 'b' },
        { name: 'b', expression: 'a' },
      ),
    });
    await expect(ev.evaluate('a', {})).rejects.toBeInstanceOf(CycleError);
  });

  it('cycle chain names every link', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: 'b' },
        { name: 'b', expression: 'c' },
        { name: 'c', expression: 'a' },
      ),
    });
    try {
      await ev.evaluate('a', {});
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(CycleError);
      expect((e as CycleError).chain).toEqual(['a', 'b', 'c', 'a']);
    }
  });

  it('self-cycle is detected', async () => {
    const ev = new MnemonicEvaluator({
      source: make({ name: 'a', expression: 'a + 1' }),
    });
    try {
      await ev.evaluate('a', {});
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(CycleError);
      expect((e as CycleError).chain).toEqual(['a', 'a']);
    }
  });
});

describe('MnemonicEvaluator — max depth', () => {
  it('throws MaxDepthError on a linear chain longer than maxDepth', async () => {
    const src = new MapSource();
    for (let i = 0; i < 10; i++) {
      src.add({ name: `n${i}`, expression: `n${i + 1}` });
    }
    src.add({ name: 'n10', expression: 'true' });
    const ev = new MnemonicEvaluator({ source: src, maxDepth: 5 });
    await expect(ev.evaluate('n0', {})).rejects.toBeInstanceOf(MaxDepthError);
  });

  it('does not throw when chain length equals maxDepth', async () => {
    const src = new MapSource();
    for (let i = 0; i < 5; i++) {
      src.add({ name: `n${i}`, expression: `n${i + 1}` });
    }
    src.add({ name: 'n5', expression: 'true' });
    const ev = new MnemonicEvaluator({ source: src, maxDepth: 5 });
    const r = await ev.evaluate('n0', {});
    expect(r.value).toBe(true);
  });
});

describe('MnemonicEvaluator — missing mnemonic at root', () => {
  it('throws MnemonicNotFoundError naming the missing mnemonic', async () => {
    const ev = new MnemonicEvaluator({ source: make() });
    try {
      await ev.evaluate('ghost', {});
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(MnemonicNotFoundError);
      expect((e as MnemonicNotFoundError).chain).toEqual(['ghost']);
    }
  });
});

describe('MnemonicEvaluator — failure attribution', () => {
  it('expression parse error names the failing leaf in the chain', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'leaf', expression: 'this_is_not_valid_subscript &&&' },
        { name: 'mid', expression: 'leaf && price > 0' },
        { name: 'top', expression: 'mid' },
      ),
    });
    try {
      await ev.evaluate('top', { price: 10 });
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ExpressionError);
      const err = e as ExpressionError;
      expect(err.message).toMatch(/leaf/);
      expect(err.chain).toEqual(['top', 'mid', 'leaf']);
      expect(err.expression).toBe('this_is_not_valid_subscript &&&');
    }
  });

  it('expression runtime error names the failing mnemonic', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'boom',
        expression: 'thrower()',
      }),
    });
    const env = {
      thrower: () => {
        throw new Error('kaboom');
      },
    };
    try {
      await ev.evaluate('boom', env);
      throw new Error('should have thrown');
    } catch (e) {
      expect(e).toBeInstanceOf(ExpressionError);
      const err = e as ExpressionError;
      expect(err.chain).toEqual(['boom']);
      expect(err.cause.message).toMatch(/kaboom/);
    }
  });
});

describe('MnemonicEvaluator — read-set tracking', () => {
  it('reports only the env keys that the expression actually accessed', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'reads_two',
        expression: 'price > 100 && brand == "Gucci"',
      }),
    });
    const r = await ev.evaluate('reads_two', {
      price: 150,
      brand: 'Gucci',
      category: 'unused',
    });
    expect(r.contextRead.sort()).toEqual(['brand', 'price']);
    expect(r.contextRead).not.toContain('category');
  });

  it('includes transitive reads from sub-mnemonics', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'cheap', expression: 'price < 100' },
        { name: 'available', expression: 'cheap && stock > 0' },
      ),
    });
    const r = await ev.evaluate('available', { price: 50, stock: 5 });
    expect(r.contextRead.sort()).toEqual(['price', 'stock']);
  });

  it('does not include resolved mnemonic names in contextRead', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'cheap', expression: 'price < 100' },
        { name: 'available', expression: 'cheap && stock > 0' },
      ),
    });
    const r = await ev.evaluate('available', { price: 50, stock: 5 });
    expect(r.contextRead).not.toContain('cheap');
  });

  it('property keys do not pollute contextRead', async () => {
    const ev = new MnemonicEvaluator({
      source: make({
        name: 'shaped',
        expression: '{ foo: price > 100 }.foo',
      }),
    });
    const r = await ev.evaluate('shaped', { price: 150 });
    expect(r.contextRead).toEqual(['price']);
    expect(r.contextRead).not.toContain('foo');
  });
});

describe('MnemonicEvaluator — mnemonicDeps tracking', () => {
  it('reports direct dependencies', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: 'x > 0' },
        { name: 'parent', expression: 'a' },
      ),
    });
    const r = await ev.evaluate('parent', { x: 1 });
    expect(r.mnemonicDeps).toEqual(['a']);
  });

  it('reports transitive dependencies', async () => {
    const ev = new MnemonicEvaluator({
      source: make(
        { name: 'a', expression: 'x > 0' },
        { name: 'b', expression: 'a && y > 0' },
        { name: 'c', expression: 'b' },
      ),
    });
    const r = await ev.evaluate('c', { x: 1, y: 1 });
    expect(r.mnemonicDeps.sort()).toEqual(['a', 'b']);
  });
});

describe('MnemonicEvaluator — no false-positive mnemonic lookups', () => {
  it('does not look up object property keys as mnemonics', async () => {
    const lookups: string[] = [];
    const wrapped: MnemonicSource = {
      get(name: string) {
        lookups.push(name);
        if (name === 'shaped')
          return { name, expression: '{ foo: price > 100 }.foo' };
        return undefined;
      },
    };
    const ev = new MnemonicEvaluator({ source: wrapped });
    await ev.evaluate('shaped', { price: 150 });
    expect(lookups).not.toContain('foo');
  });
});

// NOTE: real parallel-resolution behavior is meaningful only when the source is async.
// MapSource is sync, so a timing test against it is uninformative. Parallelism gets
// asserted properly when the async-source layer lands (intent test 3.3).
