---
title: Execution time
weight: 20
---
Time spent creating resources and pipelines, running the shader, and reading the
results back. This is measured on the CPU and includes waiting for the GPU, so
treat small changes with caution.

{{< trend metric="execute_time" title="Execution" >}}

{{< trend metric="pipeline_time" title="Pipeline creation" >}}
