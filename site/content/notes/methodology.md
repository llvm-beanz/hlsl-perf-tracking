---
title: How we measure
weight: 10
---
Twice a day, a Windows on Arm machine builds the latest Clang and DXC as release
builds without assertions. It then runs the offload test suite four times: each
compiler on DirectX and on Vulkan. Tests run one at a time, so they don't slow each
other down.

## Reading the trend charts

The overall trends show change relative to the first run in the selected range.
Each run is compared with the one before it using only the tests that passed in
both, and those changes are combined as a geometric mean. Every test counts
equally, and adding or fixing tests doesn't move the line.

Because each line starts at zero, trend charts show how a compiler has changed, not
which compiler is faster. To see that, use [Compare runs](/compare/).

## What to watch out for

- **Timings are noisy.** A single jump may not be real. Look for a level that holds
  over several runs.
- **Only passing tests count.** A test that fails partway would look faster.
- **DXIL and SPIR-V counts aren't comparable.** They are different instruction sets.
