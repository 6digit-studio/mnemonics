import { describe, it, expect } from 'bun:test';
import { analyzeExpression } from '../src/analyze.ts';

describe('analyze', () => {
  describe('reads', () => {
    it('finds bare identifiers used as values', () => {
      const a = analyzeExpression('price > 100');
      expect(a.reads).toEqual(['price']);
      expect(a.calls).toEqual([]);
      expect(a.propertyKeys).toEqual([]);
    });

    it('finds multiple value reads in a binary expression', () => {
      const a = analyzeExpression('price > 100 && brand == "Gucci"');
      expect(a.reads.sort()).toEqual(['brand', 'price']);
    });

    it('finds reads on both sides of arithmetic', () => {
      const a = analyzeExpression('a + b * c - d');
      expect(a.reads.sort()).toEqual(['a', 'b', 'c', 'd']);
    });

    it('finds reads inside ternaries', () => {
      const a = analyzeExpression('x ? y : z');
      expect(a.reads.sort()).toEqual(['x', 'y', 'z']);
    });

    it('finds reads inside array literals', () => {
      const a = analyzeExpression('[a, b, c]');
      expect(a.reads.sort()).toEqual(['a', 'b', 'c']);
    });

    it('does not include literal numbers, strings, or booleans as reads', () => {
      const a = analyzeExpression('42 + "hello" + true + null');
      expect(a.reads).toEqual([]);
    });
  });

  describe('property keys are not reads', () => {
    it('object literal keys are not reads', () => {
      const a = analyzeExpression('{ foo: 1, bar: 2 }');
      expect(a.reads).toEqual([]);
      expect(a.propertyKeys.sort()).toEqual(['bar', 'foo']);
    });

    it('property access keys are not reads', () => {
      const a = analyzeExpression('obj.bar.baz');
      expect(a.reads).toEqual(['obj']);
      expect(a.propertyKeys.sort()).toEqual(['bar', 'baz']);
    });

    it('the canonical { foo: price > 100 }.foo case', () => {
      const a = analyzeExpression('{ foo: price > 100 }.foo');
      expect(a.reads).toEqual(['price']);
      expect(a.propertyKeys).toEqual(['foo']);
    });
  });

  describe('calls vs reads', () => {
    it('bare-name calls go to calls, args go to reads', () => {
      const a = analyzeExpression('ref("foo")');
      expect(a.calls).toEqual(['ref']);
      expect(a.reads).toEqual([]);
    });

    it('a name only used as a read is not a call', () => {
      const a = analyzeExpression('price > 100');
      expect(a.calls).toEqual([]);
    });

    it('a value read alongside a call', () => {
      const a = analyzeExpression('ref("foo") || price > 100 && obj.bar');
      expect(a.calls).toEqual(['ref']);
      expect(a.reads.sort()).toEqual(['obj', 'price']);
      expect(a.reads).not.toContain('bar');
      expect(a.calls).not.toContain('price');
    });

    it('method calls leave the object as a read and method as propertyKey', () => {
      const a = analyzeExpression('obj.method(x)');
      expect(a.reads.sort()).toEqual(['obj', 'x']);
      expect(a.propertyKeys).toEqual(['method']);
      expect(a.calls).toEqual([]);
    });

    it('with(prompt: "hi", body) parses as a call to "with" with prompt as a propertyKey', () => {
      const a = analyzeExpression('with(prompt: "hi", body)');
      expect(a.calls).toEqual(['with']);
      expect(a.propertyKeys).toEqual(['prompt']);
      expect(a.reads).toEqual(['body']);
    });
  });

  describe('determinism', () => {
    it('returns sorted, deduped lists', () => {
      const a = analyzeExpression('a && b && a && c && b');
      expect(a.reads).toEqual(['a', 'b', 'c']);
    });
  });
});
