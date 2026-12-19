---
title: Shader size
weight: 30
---
Instructions counted in the compiled shaders. These are exact, so any change is
real, but fewer instructions doesn't always mean a faster shader.

{{< trend metric="instruction_count" suites="dxc-d3d12,clang-d3d12" title="DXIL instructions" >}}

{{< trend metric="instruction_count" suites="dxc-vk,clang-vk" title="SPIR-V instructions" >}}
