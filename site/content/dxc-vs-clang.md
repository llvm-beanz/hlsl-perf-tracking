---
title: DXC vs Clang
weight: 5
---
How Clang compares with DXC on the same API, and whether the gap is closing. Select
a point on a chart to see that run test by test.

{{< compiler-trend metric="compile_time" title="Compile time" >}}

{{< compiler-trend metric="gpu_execute_time" title="GPU execution time" >}}

{{< compiler-trend metric="execute_time" title="Execution time on the CPU" >}}

GPU execution time comes from GPU timestamps around the dispatch, so it measures the
generated code. Execution time on the CPU includes waiting for the GPU and the work
around it, so it moves around more than compile time. [How we measure](/notes/methodology/) explains how
the comparison works.

{{< compiler-counters >}}

Fewer instructions doesn't always mean a faster shader. The counters also overlap, so
they don't add up to the total.
