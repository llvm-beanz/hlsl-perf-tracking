# hlsl-perf-tracking
Repository for tracking HLSL compiler performance

## Collecting profiles

The [Profile HLSL compilers](.github/workflows/profile.yaml) workflow runs twice
a day and on demand. On each self-hosted Windows machine in its matrix, it:

1. Builds DXC, Clang, the
   [offload test suite](https://github.com/llvm/offload-test-suite) and
   [shader analyzers](https://github.com/llvm-beanz/dxil-tools).
2. Runs the suite four times: DXC and Clang, each on DirectX and Vulkan. Tests
   run one at a time to keep the timings steady.
3. Uploads a `profiles-<machine>` artifact, kept for 90 days.

| File | Contents |
|---|---|
| `dxc-d3d12.profile`, `clang-d3d12.profile`, `dxc-vk.profile`, `clang-vk.profile` | Output of `utils/summarize_traces.py`, ready for the comparison notebook |
| `<suite>.lit.json` | Outcome of every test |
| `run.json` | Commits that were built, the machine's devices, and totals and failures per suite |

Failing tests don't fail the workflow. Their traces are still in the profiles and
may be incomplete, so check `failed_tests` in `run.json` when comparing. The
workflow fails if a suite can't run, or produces no compile traces, no runtime
traces or no shader statistics.

DXIL and SPIR-V counters describe different instruction sets, so compare DXC with
Clang on the same API rather than DirectX with Vulkan.

Runners need Visual Studio with the C++ and ATL components for their
architecture, CMake, Ninja, Python, Git Bash and the Vulkan SDK (for `spirv-dis`).

To try a change quickly, start the workflow by hand with a `test-filter` such as
`WaveOps`.

`utils/run_suites.py` does the running and summarizing, and also works on a local
build configured with `-DOFFLOADTEST_ENABLE_PROFILING=ON` and
`-DOFFLOADTEST_SHADER_ANALYZER=<path>`. On Windows the analyzer must be an `.exe`,
so use `utils/make_launcher.py` to wrap `shader-analyze.py`.
