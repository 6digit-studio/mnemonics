# 6digit-mnemonics

Greenfield rebuild. Inspired by `@6digit/mnemonics` v0.3.0 in
`~/src/6digit-studio/packages/mnemonics/`, but owes it nothing.

## Posture: brutal

- No backwards compatibility with the old package. None.
- No compat shims, no API parity goals, no migration path.
- If a name, shape, or abstraction from the old package is wrong, change it.
  If it's right, we can keep it — but only because it's right, not because
  it was there.
- The old package keeps existing where it is. This repo is not a fork of it.
  It is a separate thing that happens to share a problem domain.

## What this means in practice

- Redesign the type system from scratch. Don't import or copy types just to
  preserve symmetry.
- Pick the expression substrate fresh (Subscript or otherwise). Justify it.
- Drop anything (caching strategy, schema targeting, `evaluateMany`,
  Fragment coupling) unless we re-derive a need for it.
- Fail loudly. Cycles, missing refs, type mismatches, validation failures —
  all structural, all noisy. No `any`-typed escape hatches in the core.
