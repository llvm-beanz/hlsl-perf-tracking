---
title: How we measure
weight: 10
---
Every six hours, a Windows on Arm machine builds the latest Clang and DXC as release
builds without assertions, both compiled with clang-cl. It then runs the offload test
suite four times: each compiler on DirectX and on Vulkan. Tests run one at a time, so
they don't slow each other down.

## Reading the trend charts

The overall trends show change relative to the first run in the selected range.
Each run is compared with the one before it using only the tests that passed in
both, and those changes are combined as a geometric mean. Every test counts
equally, and adding or fixing tests doesn't move the line.

Because each line starts at zero, these charts show how a compiler has changed, not
which compiler is faster.

## Comparing DXC and Clang

[DXC vs Clang](/dxc-vs-clang/) compares the two compilers within the same run and on
the same API, using only the tests that both of them passed. The times shown are
geometric means, so every test counts equally however long it takes.

Unlike the other trends, this one can shift a little when a new test starts passing,
because the set of shared tests changes. Point at the chart to see how many tests
each run compared.

## What to watch out for

- **Timings are noisy.** A single jump may not be real. Look for a level that holds
  over several runs.
- **GPU time comes from GPU timestamps.** The offloader writes them to their own
  file, apart from the CPU trace, because the GPU has a clock of its own. GPU
  execution time covers only the dispatch or draw; GPU time with copies adds the
  uploads and the copies back. Metal reports only the total.
- **Pipeline creation is measured separately.** DirectX caches compiled shaders on
  disk, so creating a pipeline can take many times longer on one run than the next.
  Execution time leaves it out.
- **Only passing tests count.** A test that fails partway would look faster.
- **DXIL and SPIR-V counts aren't comparable.** They are different instruction sets.
