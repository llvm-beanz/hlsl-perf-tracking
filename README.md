# hlsl-perf-tracking
Repository for tracking HLSL compiler performance. Results are at
[hlsl-perf.dev](https://hlsl-perf.dev).

## Collecting profiles

The [Profile HLSL compilers](.github/workflows/profile.yaml) workflow runs every
six hours and on demand. On each self-hosted Windows machine in its matrix, it:

1. Builds DXC, Clang, the
   [offload test suite](https://github.com/llvm/offload-test-suite) and
   [shader analyzers](https://github.com/llvm-beanz/dxil-tools).
2. Runs the tests in the suite's `test/Profiling` directory, which are written to
   be measured, with DXC and Clang, each on DirectX and Vulkan. Tests run one at a
   time, and each suite runs five times, taking turns with the others. The
   published timings are the medians.
3. Uploads a `profiles-<machine>` artifact, kept for 90 days.

| File | Contents |
|---|---|
| `dxc-d3d12.profile`, `clang-d3d12.profile`, `dxc-vk.profile`, `clang-vk.profile` | Output of `utils/summarize_traces.py` for every repetition, ready for the comparison notebook. Each trace has a `repeat` number |
| `<suite>.lit.json` | Outcome of every test. A test only passes if it passed every time, and `repeat_codes` has each outcome |
| `run.json` | Commits that were built, the machine's devices, and totals and failures per suite |

To run something else, start the workflow by hand and set `tests` to another
directory of the suite, such as `WaveOps`, or to `all`. Set `repeats` to change how
many times each suite runs. Only runs of `test/Profiling` are published, apart
from experiments.

Failing tests don't fail the workflow. Their traces are still in the profiles and
may be incomplete, so check `failed_tests` in `run.json` when comparing. The
workflow fails if a suite can't run, or produces no compile traces, no runtime
traces or no shader statistics.

DXIL and SPIR-V counters describe different instruction sets, so compare DXC with
Clang on the same API rather than DirectX with Vulkan.

Runners need Visual Studio with the C++, ATL and Clang components for their
architecture (everything is built with clang-cl), CMake, Ninja, Python, Git Bash
and the Vulkan SDK (for `spirv-dis`).

### Experiments

To profile a branch before it's merged, start the workflow by hand and set
`llvm-ref`, `dxc-ref` or both. For a fork, also set `llvm-repo` or `dxc-repo`. A ref
can also be a tag, a full SHA, or `refs/pull/<number>/merge` for a pull request
merged into the latest main.

Both compilers are always built, because the suites need parts of each. Only the
suites of the compilers you changed are run. The results don't count towards the
trends, and can be selected on the [Compare runs](https://hlsl-perf.dev/compare/) page.

To try a change quickly, add a `test-filter` such as `WaveOps`.

`utils/run_suites.py` does the running and summarizing, and also works on a local
build configured with `-DOFFLOADTEST_ENABLE_PROFILING=ON` and
`-DOFFLOADTEST_SHADER_ANALYZER=<path>`. On Windows the analyzer must be an `.exe`,
so use `utils/make_launcher.py` to wrap `shader-analyze.py`.

## Publishing

When a profiling run finishes, [Publish profiles](.github/workflows/publish.yaml)
copies its artifacts to a Cloudflare R2 bucket and updates the small files that the
website loads. Experiments are only available for comparisons. Other runs with a
`test-filter` aren't published at all. `utils/publish_profiles.py` does the work and describes the
files.

The bucket has two folders. `raw/` is the permanent record. `data/` can always be
regenerated from it, which happens when the code that makes it changes, or when you
run the workflow with `rebuild`.

### Setup

1. In Cloudflare, create an R2 bucket and connect a custom domain to it. The
   `r2.dev` address works for a first try, but it's rate limited.
2. Add this CORS policy to the bucket. The second address allows local previews.

   ```json
   [
     {
       "AllowedOrigins": ["https://hlsl-perf.dev", "http://localhost:1313"],
       "AllowedMethods": ["GET", "HEAD"]
     }
   ]
   ```
3. Create an R2 API token with "Object Read & Write" access to only this bucket.
4. In this repository's settings, under "Secrets and variables" > "Actions", add:

   | Kind | Name | Value |
   |---|---|---|
   | Secret | `R2_ACCESS_KEY_ID` | From the token |
   | Secret | `R2_SECRET_ACCESS_KEY` | From the token |
   | Variable | `R2_ACCOUNT_ID` | Your Cloudflare account ID |
   | Variable | `R2_BUCKET` | The bucket's name |
   | Variable | `DATA_URL` | `https://YOUR-DATA-DOMAIN/data` |
5. Under "Pages", set the source to "GitHub Actions".

## Website

The site in [`site/`](site/README.md) deploys when changes to it reach `main`. To
preview it locally, run `docker compose up` and open http://localhost:1313.
