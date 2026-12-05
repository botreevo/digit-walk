# Digit Walk

**https://botreevo.github.io/digit-walk/**

A random walk driven by the digits of a constant. Pick π, e, √2, √3, φ, ln 2, Champernowne's
constant or truly random digits, write them in any base from 2 to 64, and each digit becomes a step.

- **Absolute** directions: digit *d* in base *b* points at angle 2π·*d*/*b*. Base 4 gives the
  familiar lattice walk.
- **Turtle** directions: digit *d* turns the walker by (2*d* − (*b* − 1))·π/*b* from its current
  heading. This makes base 2 interesting: in absolute mode, base 2 can only go left or right.

Progress runs on a log scale: the first few steps are slow enough to watch one at a time, and each
later decade takes the same time as the one before it. Colours cycle per decade by default. The
view zooms out as the walk spreads. The bar at the bottom is log-scaled too: click or drag it to scrub.

Settings live in the URL hash, so a link reproduces the walk (except the random one).

## How the digits are made

`digits.js` runs in a Web Worker and uses only `BigInt`:

- π by the Chudnovsky series, e by Σ 1/k!, and ln 2 by
  18·atanh(1/26) − 2·atanh(1/4801) + 8·atanh(1/8749). All three use binary splitting.
- √2, √3 and φ by an integer square root (recursive Newton).
- Conversion to the chosen base uses `BigInt#toString` up to base 36, and divide-and-conquer above it.

The constant is computed as ⌊c · b^(n+g)⌋ with guard digits *g*, so every digit shown is exact.
A million digits of π take about 1.5 s.

`node test/digits.test.js` checks known prefixes in several bases and that the last digits don't
change when more are computed.

## How it draws

- Each layer is a canvas drawn at a fixed scale. New steps are added to the visible one, and
  zooming is a CSS transform on it, so nothing repaints the whole screen each frame.
- When the walk next needs to zoom depends only on the walk, not on timing. So while one zoom
  is showing, `render-worker.js` already renders the layer for the next one, off the main thread.
- Once steps are a couple of pixels or less, they're plotted straight into a pixel buffer
  rather than stroked as thousands of tiny anti-aliased path segments.

No build step, no dependencies: just static files.
