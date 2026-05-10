import { parse } from 'subscript/justin';
import type { AST } from 'subscript';
import type { Analysis } from './types.js';

type Sets = {
  reads: Set<string>;
  calls: Set<string>;
  propertyKeys: Set<string>;
};

export function parseExpression(source: string): AST {
  return parse(source);
}

export function analyze(ast: AST): Analysis {
  const sets: Sets = {
    reads: new Set(),
    calls: new Set(),
    propertyKeys: new Set(),
  };
  walk(ast, sets);
  return {
    reads: [...sets.reads].sort(),
    calls: [...sets.calls].sort(),
    propertyKeys: [...sets.propertyKeys].sort(),
  };
}

export function analyzeExpression(source: string): Analysis {
  return analyze(parseExpression(source));
}

function walk(node: AST, out: Sets): void {
  if (typeof node === 'string') {
    out.reads.add(node);
    return;
  }
  if (!Array.isArray(node) || node.length === 0) return;

  const head = node[0];

  if (head === null || head === undefined) return;

  if (head === '()') {
    const callee = node[1];
    const args = node[2];
    if (typeof callee === 'string') {
      out.calls.add(callee);
    } else if (callee !== null && callee !== undefined) {
      walk(callee as AST, out);
    }
    if (args !== null && args !== undefined) walk(args as AST, out);
    return;
  }

  if (head === '.') {
    const obj = node[1];
    const prop = node[2];
    if (obj !== null && obj !== undefined) walk(obj as AST, out);
    if (typeof prop === 'string') {
      out.propertyKeys.add(prop);
    } else if (prop !== null && prop !== undefined) {
      walk(prop as AST, out);
    }
    return;
  }

  if (head === ':') {
    const key = node[1];
    const val = node[2];
    if (typeof key === 'string') {
      out.propertyKeys.add(key);
    } else if (key !== null && key !== undefined) {
      walk(key as AST, out);
    }
    if (val !== null && val !== undefined) walk(val as AST, out);
    return;
  }

  for (let i = 1; i < node.length; i++) {
    const child = node[i];
    if (child !== null && child !== undefined) walk(child as AST, out);
  }
}
