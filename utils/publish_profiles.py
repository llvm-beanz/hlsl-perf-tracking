#!/usr/bin/env python3
"""Turn profile artifacts into the small files that the website loads.

  publish_profiles.py add DIRECTORY...   add runs found under these directories
  publish_profiles.py rebuild            regenerate the data from the raw copies

raw/<dataset>/<run>/ keeps an untouched copy of every artifact and is the source
of truth. Everything in data/ can be regenerated from it. A dataset is one kind of
machine, named by the profiling workflow:

  data/<dataset>/index.json              runs, metrics and suites
  data/<dataset>/overview.json           suite-wide trend of every metric
  data/<dataset>/compilers.json          DXC against Clang in every run
  data/<dataset>/tests.json              names of all tests
  data/<dataset>/tests/<test>.json       history of one test
  data/<dataset>/runs/<run>/<suite>.json every test in one run, for comparisons

All files are gzipped under their plain names, and must be served with
"Content-Encoding: gzip".

Series are arrays that line up with the "runs" array in index.json, which is in
publishing order rather than date order. A short array means the rest is missing.

When a suite ran each test more than once, every value is the median over the
repetitions.

Runs of other branches are experiments. They only have an entry in the "experiments"
array in index.json and their files in runs/, so they can be compared with other runs
without affecting anything else.
"""

import argparse
import gzip
import json
import math
import re
import shutil
import sys
from collections import defaultdict
from statistics import median
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent / "notebooks"))
sys.path.insert(0, str(Path(__file__).resolve().parent))
from run_suites import TRACKED, experiment  # noqa: E402
from trace_comparison import (  # noqa: E402
    gpu_measurements,
    measurements,
    repetitions,
    shader_counters,
)

# Increase this, and the number in site/assets/js/data.js, when changing the
# format in a way the current site can't read. Adding a metric isn't such a change.
SCHEMA = 1

# Suites in display order. The order also decides each suite's chart color.
SUITES = ["dxc-d3d12", "clang-d3d12", "dxc-vk", "clang-vk"]
APIS = ["d3d12", "vk"]

# Timings: metric -> (label, trace kind, probe name in the summaries).
# "command" is the whole compiler invocation. Execution uses ExecuteProgram
# rather than the whole offloader, whose total includes running the shader
# analyzer. Pipeline creation is taken out of it, because DirectX caches compiled
# pipelines on disk: the same test can be many times slower when it isn't cached.
TIMINGS = {
    "compile_time": ("Compile time", "compile", "command"),
    "frontend_time": ("Compiler frontend time", "compile", "Frontend"),
    "backend_time": ("Compiler backend time", "compile", "Backend"),
    "execute_time": ("Execution time", "runtime", "ExecuteProgram"),
    "pipeline_time": ("Pipeline creation time", "runtime", "CreatePipeline"),
}
# GPU timings: metric -> (label, span in the offloader's -gpu-timings output).
# These come from GPU timestamps, so they leave out the CPU's share of running a
# test: recording commands, submitting them and waiting. Metal can only time the
# whole submission, so it has just the total.
GPU_TIMINGS = {
    "gpu_execute_time": ("GPU execution time", "Execute"),
    "gpu_total_time": ("GPU time with copies", "Total"),
}
COUNTERS = {
    "instruction_count": "Instructions",
    "basic_block_count": "Basic blocks",
    "alu_count": "ALU instructions",
    "special_math_count": "Special math instructions",
    "memory_count": "Memory instructions",
    "texture_sampling_count": "Texture sampling instructions",
    "coordination_count": "Atomic, barrier and wave instructions",
}
METRICS = {
    **{key: {"label": label, "unit": "ms"} for key, (label, _, _) in TIMINGS.items()},
    **{key: {"label": label, "unit": "ms"} for key, (label, _) in GPU_TIMINGS.items()},
    **{key: {"label": label, "unit": ""} for key, label in COUNTERS.items()},
}


def read_bytes(path):
    data = path.read_bytes()
    return gzip.decompress(data) if data[:2] == b"\x1f\x8b" else data


def read(path, default=None):
    if default is not None and not path.exists():
        return default
    return json.loads(read_bytes(path))


def write_bytes(path, data):
    """Write gzipped data, leaving unchanged files alone so they aren't uploaded."""
    data = gzip.compress(data, mtime=0)
    if path.exists() and path.read_bytes() == data:
        return
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(data)


def write(path, value):
    text = json.dumps(value, separators=(",", ":"), allow_nan=False)
    write_bytes(path, text.encode())


def safe(name):
    return re.sub(r"[^A-Za-z0-9_-]+", "-", name).strip("-") or "unnamed"


def test_path(dataset, test):
    if any(part in ("", ".", "..") for part in test.split("/")):
        raise ValueError(f"unsafe test name: {test!r}")
    return dataset / "tests" / f"{test}.json"


def branch_name(source, repository, ref):
    """Shorten a repository and ref for display, such as "someone:branch"."""
    pull = re.fullmatch(r"refs/pull/(\d+)/(?:head|merge)", ref)
    if pull:
        ref = f"PR #{pull[1]}"
    elif re.fullmatch(r"[0-9a-f]{40}", ref):
        ref = ref[:9]
    else:
        ref = re.sub(r"^refs/(heads|tags)/", "", ref)
    usual = TRACKED[source][0]
    return ref if repository == usual else f"{repository.split('/')[0]}:{ref}"


def suite_outcomes(directory, suite):
    """Return the names of the tests that passed, and how many failed."""
    results = read(directory / f"{suite}.lit.json")["tests"]
    passed = {
        result["name"].split(" :: ", 1)[-1]
        for result in results
        if result["code"] in ("PASS", "FLAKYPASS")
    }
    failures = ("FAIL", "XPASS", "TIMEOUT", "UNRESOLVED")
    return passed, sum(result["code"] in failures for result in results)


def pipeline_creation(summary):
    """Return {test: {repetition: microseconds}} spent creating pipelines.

    A repetition that creates no pipelines spent 0.
    """
    return {
        test["name"]: {
            repeat: sum(
                total["duration_us"]
                for trace in traces
                for total in trace["totals"]
                if total["name"] == "CreatePipeline"
            )
            for repeat, traces in repetitions(
                trace for trace in test["traces"] if trace["kind"] == "runtime"
            ).items()
        }
        for test in summary["tests"]
    }


def suite_values(directory, suite, passed):
    """Return {test: {metric: value}} for the tests that passed.

    Others may have stopped partway, which would look like an improvement.
    """
    summary = {suite: read(directory / f"{suite}.profile")}
    pipelines = pipeline_creation(summary[suite])
    values = defaultdict(dict)
    for metric, (_, kind, probe) in TIMINGS.items():
        for row in measurements(summary, kind, probe):
            if row["test"] in passed and row["duration_us"] is not None:
                duration = row["duration_us"]
                if metric == "execute_time":
                    # Each repetition separately, since caching makes pipeline
                    # creation much slower the first time.
                    created = pipelines[row["test"]]
                    duration = median(
                        value - created.get(repeat, 0)
                        for repeat, value in row["samples_us"].items()
                    )
                values[row["test"]][metric] = round(duration / 1000, 4)
    for metric, (_, span) in GPU_TIMINGS.items():
        for row in gpu_measurements(summary, span):
            if row["test"] in passed and row["duration_us"] is not None:
                values[row["test"]][metric] = round(row["duration_us"] / 1000, 4)
    for row in shader_counters(summary):
        # Rows that name a function are already included in the shader's totals.
        if row["test"] in passed and not row["function"] and row["counter"] in COUNTERS:
            entry = values[row["test"]]
            entry[row["counter"]] = entry.get(row["counter"], 0) + row["value"]
    return dict(values)


def scalar(text):
    """Read one of api-query's YAML scalars, which may be a quoted string."""
    text = text.strip()
    if text.startswith('"'):
        try:
            return json.loads(text)  # Its escapes are the same as JSON's.
        except ValueError:
            return text.strip('"')
    return text


def environment(run):
    """Describe the machine a run used, from the api-query output in run.json.

    That output is YAML, read here with a few rules so that publishing needs no
    packages. Only the parts the website shows are kept.
    """
    host, devices, section = {}, [], None
    for line in (run.get("devices") or "").splitlines():
        if line and not line.startswith(" ") and not line.startswith("-"):
            section = line.rstrip(":")
            continue
        key, colon, value = line.strip().removeprefix("- ").partition(":")
        if not colon:
            continue
        if section == "Host" and line.startswith("  ") and not line.startswith("   "):
            host[key] = scalar(value)
        elif section == "Devices" and line.startswith("- "):
            devices.append({})
        if section == "Devices" and devices and len(line) - len(line.lstrip(" -")) == 2:
            names = {"API": "api", "Description": "description", "Driver": "driver",
                     "Driver Version": "driver_version"}
            if key in names:
                devices[-1][names[key]] = scalar(value)
    os = " ".join(
        part for part in (host.get("Operating System"), host.get("OS Version"),
                          host.get("Architecture")) if part
    )
    result = {
        "os": os or None,
        "devices": devices,
        "cxx_compilers": run.get("cxx_compilers") or {},
        "compiler_binaries": run.get("compiler_binaries") or {},
        "jobs": run.get("jobs"),
    }
    return {key: value for key, value in result.items() if value not in (None, [], {})}


def keep_raw(directory, destination):
    for path in sorted(directory.iterdir()):
        if path.is_file():
            write_bytes(destination / path.name, read_bytes(path))


def add_runs(directories, data, raw=None):
    """Add run directories to the data. Returns how many were added."""
    datasets = defaultdict(list)
    for directory in directories:
        run = read(directory / "run.json")
        started = datetime.fromisoformat(run["started"]).astimezone(timezone.utc)
        name = started.strftime("%Y%m%dT%H%M%SZ")
        if run.get("github_run_id"):
            name += f"-{run['github_run_id']}"
        if not experiment(run.get("requested") or {}):
            if run.get("filter"):
                print(f"::notice::Skipped {name}: it only ran tests matching {run['filter']!r}")
                continue
            # Older runs don't say, and ran the whole suite once.
            if run.get("default_tests") is False:
                print(f"::notice::Skipped {name}: it ran the tests in {run['tests']!r}")
                continue
        dataset = safe(run["machine"])
        if raw:
            keep_raw(directory, raw / dataset / name)
        datasets[dataset].append((started, name, run, directory))

    for dataset, runs in datasets.items():
        root = data / dataset
        index = read(root / "index.json", {"runs": []})
        experiments = {run["id"]: run for run in index.get("experiments", [])}
        positions = {run["id"]: i for i, run in enumerate(index["runs"])}
        updates = defaultdict(dict)  # test -> {(suite, metric, position): value}
        touched = set()
        for started, name, run, directory in sorted(runs, key=lambda entry: entry[:2]):
            changed = experiment(run.get("requested") or {})
            suites, measured = {}, {}
            for suite in SUITES:
                if not (directory / f"{suite}.profile").exists():
                    continue
                passed, failed = suite_outcomes(directory, suite)
                tests = suite_values(directory, suite, passed)
                if not tests:
                    print(f"::warning::{name}: {suite} has no usable measurements")
                    continue
                suites[suite] = {
                    "passed": len(passed),
                    "failed": failed,
                    "measured": len(tests),
                }
                metrics = [m for m in METRICS if any(m in v for v in tests.values())]
                write(
                    root / "runs" / name / f"{suite}.json",
                    {
                        "metrics": metrics,
                        "tests": {
                            test: [tests[test].get(m) for m in metrics]
                            for test in sorted(tests)
                        },
                    },
                )
                measured[suite] = tests
            record = {
                "id": name,
                "time": started.isoformat(),
                "host": run.get("host"),
                "github_run_id": run.get("github_run_id"),
                "sources": run.get("sources", {}),
                "tests": run.get("tests", "all"),
                "repeats": run.get("repeats", 1),
                "environment": environment(run),
                "suites": suites,
            }
            if changed:
                record["experiment"] = {
                    source: branch_name(source, *ref) for source, ref in changed.items()
                }
                if run.get("filter"):
                    record["filter"] = run["filter"]
                experiments[name] = record
                print(f"Added experiment {name} to {dataset}: {', '.join(suites) or 'no suites'}")
                continue
            position = positions.setdefault(name, len(index["runs"]))
            touched.add(position)
            for suite, tests in measured.items():
                for test, values in tests.items():
                    for metric, value in values.items():
                        updates[test][suite, metric, position] = value
            if position == len(index["runs"]):
                index["runs"].append(record)
            else:
                index["runs"][position] = record
            print(f"Added {name} to {dataset}: {', '.join(suites) or 'no suites'}")

        overview = Overview(index["runs"])
        compilers = Compilers(len(index["runs"]))
        names = set(updates)
        if (root / "tests").is_dir():
            names |= {
                path.relative_to(root / "tests").as_posix()[: -len(".json")]
                for path in (root / "tests").rglob("*.json")
            }
        for test in sorted(names):
            path = test_path(root, test)
            history = read(path, {})
            history = update_history(history, touched, updates.get(test, {}))
            write(path, history)
            overview.add(history)
            compilers.add(history)
        write(root / "overview.json", overview.result())
        write(root / "compilers.json", compilers.result())
        write(root / "tests.json", sorted(names))
        # Last, because the site treats everything listed here as available.
        write(
            root / "index.json",
            {
                "schema": SCHEMA,
                "suites": SUITES,
                "metrics": METRICS,
                "runs": index["runs"],
                "experiments": sorted(experiments.values(), key=lambda run: run["id"]),
            },
        )
    return sum(len(runs) for runs in datasets.values())


def update_history(history, touched, updates):
    """Return {suite: {metric: [value per run]}} with the updates applied."""
    for metrics in history.values():
        for series in metrics.values():
            for position in touched:  # Clear what a republished run had before.
                if position < len(series):
                    series[position] = None
    for (suite, metric, position), value in sorted(updates.items()):
        series = history.setdefault(suite, {}).setdefault(metric, [])
        series.extend([None] * (position + 1 - len(series)))
        series[position] = value
    # A fixed order, so that rebuilding gives exactly the same files.
    return {
        suite: {metric: history[suite][metric] for metric in METRICS if metric in history[suite]}
        for suite in SUITES
        if suite in history
    }


class Overview:
    """Suite-wide trends, computed from one test's history at a time.

    Adding or fixing tests mustn't look like a performance change. So each run is
    compared with the one before it using only the tests measured in both, as a
    geometric mean of the ratios, and those steps are multiplied together. The
    first run is 1.
    """

    def __init__(self, runs):
        by_time = sorted(range(len(runs)), key=lambda i: (runs[i]["time"], runs[i]["id"]))
        self.size = len(runs)
        self.order = {
            suite: [i for i in by_time if suite in runs[i]["suites"]] for suite in SUITES
        }
        self.steps = defaultdict(lambda: [[0.0, 0] for _ in range(self.size)])
        self.tests = defaultdict(lambda: [0] * self.size)

    def add(self, history):
        for suite, metrics in history.items():
            for metric, series in metrics.items():
                steps, tests = self.steps[suite, metric], self.tests[suite, metric]
                previous = None
                for i in self.order.get(suite, ()):
                    value = series[i] if i < len(series) else None
                    if value is not None:
                        tests[i] += 1
                        if value > 0 and previous:
                            steps[i][0] += math.log(value / previous)
                            steps[i][1] += 1
                    previous = value

    def result(self):
        result = {}
        for suite in SUITES:
            for metric in METRICS:
                tests = self.tests.get((suite, metric))
                if not tests or not any(tests):
                    continue
                steps = self.steps[suite, metric]
                index, level = [None] * self.size, 0.0
                for i in self.order[suite]:
                    if steps[i][1]:
                        level += steps[i][0] / steps[i][1]
                    if tests[i]:
                        index[i] = round(math.exp(level), 5)
                result.setdefault(suite, {})[metric] = {"index": index, "tests": tests}
        return result


class Compilers:
    """DXC against Clang within each run, computed from one test at a time.

    Each side is the geometric mean over the tests that both compilers passed on
    that API in that run. Dividing one by the other therefore gives the geometric
    mean of the per-test ratios.
    """

    def __init__(self, size):
        self.size = size
        self.sums = defaultdict(lambda: [[0.0, 0.0, 0] for _ in range(size)])

    def add(self, history):
        for api in APIS:
            dxc, clang = history.get(f"dxc-{api}", {}), history.get(f"clang-{api}", {})
            for metric in dxc.keys() & clang.keys():
                sums = self.sums[api, metric]
                for i, (a, b) in enumerate(zip(dxc[metric], clang[metric])):
                    if a and b:  # A ratio needs both to be present and not zero.
                        sums[i][0] += math.log(a)
                        sums[i][1] += math.log(b)
                        sums[i][2] += 1

    def result(self):
        def means(sums, side):
            return [
                float(f"{math.exp(entry[side] / entry[2]):.5g}") if entry[2] else None
                for entry in sums
            ]

        result = {}
        for api in APIS:
            for metric in METRICS:
                sums = self.sums.get((api, metric), [])
                if any(entry[2] for entry in sums):
                    result.setdefault(api, {})[metric] = {
                        "dxc": means(sums, 0),
                        "clang": means(sums, 1),
                        "tests": [entry[2] for entry in sums],
                    }
        return result


def find_runs(directories):
    return sorted({p.parent for d in directories for p in d.rglob("run.json")})


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--data", type=Path, default=Path("data"))
    parser.add_argument("--raw", type=Path, default=Path("raw"))
    commands = parser.add_subparsers(dest="command", required=True)
    add = commands.add_parser("add", help="add runs")
    add.add_argument("directories", type=Path, nargs="+")
    commands.add_parser("rebuild", help="regenerate the data directory")
    args = parser.parse_args()

    if args.command == "add":
        runs = find_runs(args.directories)
        if not runs:
            parser.exit(1, "error: no run.json found\n")
        add_runs(runs, args.data, args.raw)
        return
    runs = find_runs([args.raw])
    if not runs:
        parser.exit(1, f"error: no runs in {args.raw}; leaving {args.data} alone\n")
    temporary = args.data.with_name(args.data.name + ".new")
    shutil.rmtree(temporary, ignore_errors=True)
    add_runs(runs, temporary)
    shutil.rmtree(args.data, ignore_errors=True)
    temporary.rename(args.data)


if __name__ == "__main__":
    main()
