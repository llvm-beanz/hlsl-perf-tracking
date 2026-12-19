# Website

A [Hugo](https://gohugo.io) site. Pages are Markdown files in `content/`, and the
charts load their data from R2 when someone opens a page.

## Previewing

From the top of the repository, run `docker compose up` and open
http://localhost:1313. The page reloads when you save a file. The data is made up;
`compose.yaml` shows how to preview with the published data.

## Editing

| To | Do this |
|---|---|
| Change a page | Edit its file in `content/` |
| Add a page | Add a Markdown file. Ones directly in `content/` appear in the menu. |
| Add a sub-page | Add a file to a folder such as `content/notes/` |
| Add a section | Add a folder with an `_index.md` |
| Reorder the menu | Change `weight` at the top of the pages |
| Link to another page | `[Compare runs](/compare/)` |
| Update Hugo | Change the version in `compose.yaml` |

Every page starts with:

```md
---
title: Name of the page
weight: 70
---
```

## Charts and tables

Put these on a line of their own in any page:

| Shortcode | Shows |
|---|---|
| `{{< trend metric="compile_time" suites="dxc-vk,clang-vk" title="Vulkan" >}}` | Change in a metric over time. `suites` and `title` are optional. |
| `{{< compiler-comparison metrics="compile_time,execute_time" >}}` | DXC against Clang in the latest run, on each API |
| `{{< compiler-trend metric="compile_time" title="Compile time" >}}` | DXC against Clang over time. `title` is optional. |
| `{{< summary-table days="7" >}}` | Recent change in every metric |
| `{{< latest-run >}}` | Commits and test results of the latest run |
| `{{< compare >}}` | Two runs, test by test |
| `{{< test-history >}}` | One test over time |

Metrics: `compile_time`, `frontend_time`, `backend_time`, `execute_time`,
`pipeline_time`, `instruction_count`, `basic_block_count`, `alu_count`,
`special_math_count`, `memory_count`, `texture_sampling_count` and
`coordination_count`. Add more in `utils/publish_profiles.py`, then run the
"Publish profiles" workflow with `rebuild` to fill in their history.

Suites: `dxc-d3d12`, `clang-d3d12`, `dxc-vk` and `clang-vk`.

For a new kind of chart, add a function to `assets/js/` and a shortcode to
`layouts/_shortcodes/`, following `latest-run`.
