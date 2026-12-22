---
title: Overview
---
How fast Clang and DXC compile HLSL, how fast the shaders they produce run, and
how big those shaders are. Every test comes from the
[offload test suite](https://github.com/llvm/offload-test-suite) and runs every
six hours.

{{< compiler-comparison metrics="compile_time,gpu_execute_time" >}}

{{< latest-run >}}

{{< summary-table days="7" >}}

{{< trend metric="compile_time" title="Compile time" >}}

{{< trend metric="gpu_execute_time" title="GPU execution time" >}}

{{< trend metric="execute_time" title="Execution time on the CPU" >}}
