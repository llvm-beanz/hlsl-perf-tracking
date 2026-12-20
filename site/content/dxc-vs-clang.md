---
title: DXC vs Clang
weight: 5
---
How Clang compares with DXC on the same API, and whether the gap is closing. Select
a point on a chart to see that run test by test.

{{< compiler-trend metric="compile_time" title="Compile time" >}}

{{< compiler-trend metric="execute_time" title="Execution time" >}}

Execution time is measured on the CPU and includes waiting for the GPU, so it moves
around more than compile time. [How we measure](/notes/methodology/) explains how
the comparison works.

{{< compiler-counters >}}

Fewer instructions doesn't always mean a faster shader. The counters also overlap, so
they don't add up to the total.
