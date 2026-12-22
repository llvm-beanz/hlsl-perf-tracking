---
title: Execution time
weight: 20
---
GPU execution time is how long the GPU spent running the shader, from timestamps
the GPU writes before and after the dispatch or draw. It leaves out uploads, copies
back and everything the CPU does, so it's the best measure of the code each compiler
generates.

{{< trend metric="gpu_execute_time" title="GPU execution" >}}

The same timestamps also bracket uploading the inputs and copying the results back.
Metal can only time a whole submission, so it reports just this total.

{{< trend metric="gpu_total_time" title="GPU time with copies" >}}

Execution time on the CPU covers creating resources, running the shader, and
reading the results back, including waiting for the GPU. It moves around more, so
treat small changes with caution.

{{< trend metric="execute_time" title="Execution on the CPU" >}}

Creating the pipeline is when the driver compiles the shader, so it's measured on
its own. DirectX caches the result on disk. Large jumps in the DirectX lines usually
mean that the cache was empty, not that a compiler changed.

{{< trend metric="pipeline_time" title="Pipeline creation" >}}
