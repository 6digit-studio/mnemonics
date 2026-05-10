# Vision

Mnemonics is the named-meaning substrate.

A **mnemonic** is a name bound to an expression. The expression is evaluated
under a provided environment. The environment carries everything the
expression needs — entity data, ambient state, other mnemonics, native
helpers. The mnemonic itself stays a small pure thing that names a meaning.

That shape is the Reader monad: `Reader<Env, Value>`. We don't insist on the
term. The shape is what matters.

## Why this exists

Two things motivate a separate layer. They turn out to be the same thing.

1. **A vocabulary surface.** Brains are corpora of named concepts. The
   "titles → preview → full content" progressive-disclosure pattern (from
   `list_vocabulary` in 6digit-studio) wants a primitive for "named
   evaluatable concept with a summary." Mnemonics ARE that primitive. The
   brain's vocabulary is its set of mnemonics. The summary is what you show
   when the user is browsing; the expression is what runs when they pick.

2. **A semantic state-evolution surface.** The narrative engine wants to
   generate algorithmic state changes from text — "the guardian blesses your
   weapon" → a mutation that updates `weapon.blessed`, `weapon.damage`,
   `weapon.effects`. The same primitive that names a vocabulary entry can
   name a state transformation; the evaluator runs against the current world
   and produces a new value (boolean, number, object, anything).

These collapse into one model:
**a named expression evaluated under an environment.** Booleans for
predicates, objects for state evolutions, strings for narrative pieces,
references for deferred chains.

## Layers

Each layer has its own brutal invariants and its own dense test bed. Layers
build on prior layers but stay decoupled — you can use the kernel without
the vocabulary layer, the vocabulary layer without async resolvers, etc.

### L0 — Kernel  *(shipped)*

Recursive evaluator over expressions parsed by `subscript`. Reader-shaped:
every recursion derives a fresh env, never mutates. Sub-deps scoped to
this expression's own analysis (siblings cannot leak by construction). Read-
set tracked via a Proxy on the env, transitive, excludes resolved mnemonic
names. Errors carry the full chain.

**Invariants:**
- AST walk, not string scan. Property keys, method names, and call callees
  are distinguished structurally.
- No mutation of caller env. No mutation of shared sub-context.
- No `Boolean()` coercion of results. The expression returns what it returns.
- Cycles, max depth, missing root, parse errors, runtime errors all throw
  with `error.chain` naming every link.
- `contextRead` is the truth about what env keys the expression actually
  used (transitive). `mnemonicDeps` is the truth about which mnemonics
  resolved (transitive). Both are sorted, deduped, deterministic.

### L1 — Vocabulary  *(shipped)*

A mnemonic isn't just `{name, expression}` — it's a vocabulary entry with
the progressive-disclosure shape.

**Shape extension:**
```ts
type Mnemonic = {
  name: string;          // unique identifier
  summary?: string;      // one-liner shown at the title layer
  description?: string;  // longer prose for the read layer
  expression: string;    // the evaluatable meaning
  type?: string;         // optional kind hint
  returnType?: string;   // optional Zontax-style return shape
};
```

**Source extension:**
```ts
interface MnemonicSource {
  get(name: string): Mnemonic | undefined;
  list?(): Iterable<Pick<Mnemonic, 'name' | 'summary' | 'type'>>;
}
```

`list()` is the title-with-preview layer. `get()` is the full-read layer.
The split is intentional — large brains shouldn't pay full-read cost just
to enumerate.

**Invariants:**
- Listing is cheap and lossless: no expression bodies, no description
  prose. Just the names with their preview metadata.
- Every mnemonic in `list()` must be `get()`-able. No phantoms.
- `summary` and `description` are presentation, not behavior. The evaluator
  ignores them.

### L2 — Programmable resolver  *(shipped)*

The kernel originally hardcoded one resolution policy: "if a name is in
env, use it; else if it's a known mnemonic, recurse; else leave it for
subscript." That fixed policy is now expressed as one structural rule
(env-precedence) plus a default chain (custom resolvers, then mnemonic
recursion). Custom resolvers prepend.

A **resolver** is `(name, ctx) => Value | Promise<Value>`. Each name lookup
goes through the resolver chain. Default chain:

1. Env lookup (short-circuits if defined)
2. Mnemonic recursion (short-circuits if name is in source)
3. Pass-through (let subscript see the bare name and decide)

You compose chains. You replace stages. You add stages — async fetch,
quoted-ref intercept, native-call dispatch, compiled-mnemonic shortcut,
cache layer. The kernel doesn't care.

**Invariants:**
- The resolver chain is the ONLY way a name becomes a value. No special
  cases inside eval.
- Sub-mnemonic recursion is itself a resolver stage. You can replace it
  with a different recursion strategy (eager / lazy / cached / native).
- A resolver returning `undefined` means "I have no opinion, try the next
  one." A resolver returning anything else terminates the chain for that
  name.
- A resolver throwing is fail-loud. The error carries the chain.

This is what Lars meant by "the resolution point should at some point be
programmable." It's the seam between mnemonic semantics and where the
values actually come from.

### L3 — `with(...)` shadowing  *(shipped)*

The ONLY parameter-passing mechanism. `with(prompt: "hi", body)` evaluates
`body` under the current env extended with `prompt = "hi"`, then discards
the extension.

**Why this is the only mechanism:** mnemonics don't take arguments. They
pull from the environment. If you want to pass a value to a mnemonic, you
shadow the binding it reads from. This keeps mnemonics composable as pure
Reader values; the calling shape stays uniform across every site that
"invokes" a mnemonic.

**Invariants:**
- Nestable. `with(a: 1, with(b: 2, body))` extends incrementally.
- Restores the outer binding after the sub-eval. Two consecutive uses with
  different shadowings see different values.
- Shadowing affects the body's eval and its transitive sub-evals. Sub-evals
  that don't reference the shadowed name are unaffected.
- The kernel recognizes `["()", "with", ...]` as a binding form, NOT a
  function call. `with` is reserved.

### L4 — Async resolvers  *(shipped)*

Some names resolve via I/O — fetch this URL, query that LLM, await this
external service. The resolver chain must handle async cleanly.

**Invariants:**
- A resolver can return `Promise<Value>`. The kernel awaits it.
- Independent name resolutions in the same expression run in parallel.
  Sequentialism is opt-in, not the default.
- Async errors propagate with the full chain AND name the failing
  resolver, not just the failing mnemonic.

### L5 — `ref()` quotation  *(shipped)*

`ref("name")` returns a deferred-evaluation reference: a value that names
a mnemonic without running it. References can be stored in objects,
returned from expressions, passed around, and run later under a different
env via `evaluator.run(reference, env?)`.

**Invariants:**
- `ref()` is decoupled from mutations. It's a generic quotation primitive
  for any mnemonic, predicate or otherwise.
- A reference captures `{name, env-snapshot}` at the call site. Running it
  later evaluates the mnemonic against `env-snapshot ⊕ provided-env`.
- References are first-class — arrays of refs, objects with refs as
  values, all work the same.

### L6 — Mutations (separate concern)

Whether the result type is boolean, number, or object is uninteresting at
the kernel level. The kernel returns whatever the expression produces.

A "mutation" is just a mnemonic whose expression produces an object — by
convention, a transformed copy of some env-bound entity. The optional
`returnType` field describes the produced shape; an optional validator
layer can enforce it. None of this needs to live in the kernel.

If a separate package emerges around mutation-specific concerns (reducer
composition, time-travel, Zontax validation), it's a layer above this one,
not a parallel evaluator.

## Status

All six designed layers (L0 kernel through L6 mutations-as-not-a-kernel-
concern) are addressed. L0–L5 ship as code; L6 is a non-implementation —
the kernel is type-agnostic, mutations are just mnemonics that produce
objects.

71 tests, 0 skipped, typecheck clean. Run with `bun test`.

## What's next, when we want it

Things deliberately not in the kernel that remain reasonable next
moves, in roughly the order they'd matter:

- **A `MapMnemonicSource` helper.** Right now every test fixture
  hand-rolls `MapSource`. Userland will too. A factory in the package
  surface removes that boilerplate.
- **Resolver provenance.** `EvalResult.contextRead` tells you which
  env keys were read; `EvalResult.mnemonicDeps` tells you which
  mnemonics were resolved. Custom resolvers are anonymous — there's
  no way to ask "which name was resolved by which resolver." Adding a
  per-stage label and a `resolvedBy` map on EvalResult would close
  that gap. Useful for debugging, telemetry, and cache invalidation.
- **Read-set proxy granularity.** The current Proxy records every
  property access; subscript also accesses prototype-level methods
  (e.g. `.toString` on coerced values). We filter trivially right
  now. A finer model would distinguish "the expression read this
  name" from "the runtime asked this object about its prototype."
- **Lazy `with()` body evaluation.** Today, ternary branches both
  run if either contains a `with(...)`. Acceptable because expressions
  are pure; not great for cost. A lazy-thunk variant would defer
  with-body evaluation until the placeholder is actually accessed.
- **Static analysis API.** `analyzeExpression` gives you reads/calls/
  propertyKeys for a single expression. A multi-mnemonic analyzer
  that reports the dependency graph (mnemonic → mnemonic edges) is
  the obvious next thing for vocabulary tooling — "what does
  `narrative.act_one` depend on?"
- **Compile-to-target.** The expression substrate is JS-evaluated.
  For game-loop-tight contexts, a transpiler (Justin AST → C++ /
  WASM / sealed JS) is the path the old `SEMANTIC_MUTATIONS.md`
  imagined. Real work, but the surface is small.

## What we are NOT

- Not a programming language. Subscript handles the expression substrate.
- Not a workflow engine. We don't sequence, schedule, or react.
- Not a fragment store. Fragments are someone else's problem; mnemonics
  evaluate against whatever env you hand them.
- Not coupled to any particular brain, schema, or runtime. The package is
  the substrate.

## Brutal invariants (cross-cutting)

- **Greenfield.** No backwards compat to `@6digit/mnemonics` v0.3.0. None.
- **Fail loud.** Cycles, missing refs, type mismatches, validation
  failures, async errors — all structural, all noisy. No `any`-typed
  escape hatches in the core.
- **No silent skip.** If a name in `analysis.reads` isn't in env and isn't
  resolvable, that's the resolver chain's decision (default: pass to
  subscript, which will use `undefined`). It is NEVER swallowed.
- **No coercion.** Expression results pass through untouched. Booleans
  stay booleans, objects stay objects.
- **AST, not strings.** Every name-extraction question is answered by
  walking subscript's AST.
- **The chain is the truth.** Every error reports every link.
