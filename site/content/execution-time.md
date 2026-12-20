---
title: Execution time
weight: 20
---
Time spent creating resources, running the shader, and reading the results back.
This is measured on the CPU and includes waiting for the GPU, so treat small changes
with caution.

{{< trend metric="execute_time" title="Execution" >}}

Creating the pipeline is when the driver compiles the shader, so it's measured on
its own. DirectX caches the result on disk. Large jumps in the DirectX lines usually
mean that the cache was empty, not that a compiler changed.

{{< trend metric="pipeline_time" title="Pipeline creation" >}}
