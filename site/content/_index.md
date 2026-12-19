---
title: Overview
---
How fast Clang and DXC compile HLSL, how fast the shaders they produce run, and
how big those shaders are. Every test comes from the
[offload test suite](https://github.com/llvm/offload-test-suite) and runs twice a
day.

{{< compiler-comparison metrics="compile_time,execute_time" >}}

{{< latest-run >}}

{{< summary-table days="7" >}}

{{< trend metric="compile_time" title="Compile time" >}}
