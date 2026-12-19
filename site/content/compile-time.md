---
title: Compile time
weight: 10
---
Wall-clock time for the whole compiler invocation.

{{< trend metric="compile_time" suites="dxc-d3d12,clang-d3d12" title="DirectX" >}}

{{< trend metric="compile_time" suites="dxc-vk,clang-vk" title="Vulkan" >}}

## Where the time goes

{{< trend metric="frontend_time" title="Frontend" >}}

{{< trend metric="backend_time" title="Backend" >}}
