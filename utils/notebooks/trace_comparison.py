"""Prepare trace summaries for the comparison notebook without notebook dependencies."""

import json
import math
from collections import defaultdict
from pathlib import Path
from statistics import median


COMMAND_PROBES = {
    "compile": ("Compile", "ExecuteCompiler"),
    "runtime": ("Offloader",),
}


def canonical_probe(name, kind):
    if kind == "compile" and name in COMMAND_PROBES["compile"]:
        return "Compile"
    return name


def load_summaries(paths):
    if len(paths) < 2:
        raise ValueError("Select at least two named trace summaries")
    summaries = {}
    for label, path in paths.items():
        path = Path(path).expanduser()
        with path.open(encoding="utf-8") as stream:
            data = json.load(stream)
        if not isinstance(data, dict) or not isinstance(data.get("tests"), list):
            raise ValueError(f"{path}: expected a trace summary with a tests list")
        names = [test["name"] for test in data["tests"]]
        if len(set(names)) != len(names):
            raise ValueError(f"{path}: duplicate test names")
        summaries[label] = data
    return summaries


def repetitions(traces):
    """Group traces by the repetition of the suite they came from, in order.

    Summaries from before repetitions were recorded count as one repetition.
    """
    groups = defaultdict(list)
    for trace in traces:
        groups[trace.get("repeat", 0)].append(trace)
    return dict(sorted(groups.items()))


def measurements(summaries, kind="compile", probe="command", aggregation="total"):
    """Measure one total per invocation; missing probes invalidate a test's metric.

    When the suite ran more than once, the totals of each repetition are found
    separately and the median is used. `samples_us` has every repetition's value.
    """
    if kind not in COMMAND_PROBES:
        raise ValueError("kind must be 'compile' or 'runtime'")
    if aggregation not in ("total", "mean"):
        raise ValueError("aggregation must be 'total' or 'mean'")
    name = canonical_probe(
        COMMAND_PROBES[kind][0] if probe == "command" else probe, kind
    )
    rows = []
    for run, summary in summaries.items():
        for test in summary["tests"]:
            groups = repetitions(
                trace for trace in test["traces"] if trace["kind"] == kind
            )
            if not groups:
                continue
            samples, matched = {}, {}
            for repeat, traces in groups.items():
                matches = []
                for trace in traces:
                    found = [
                        total for total in trace["totals"]
                        if canonical_probe(total["name"], kind) == name
                    ]
                    if len(found) > 1:
                        raise ValueError(
                            f"{run}: {test['name']}: {trace['path']}: "
                            f"ambiguous probe {probe!r}"
                        )
                    matches.extend(found)
                matched[repeat] = matches
                if len(matches) == len(traces):
                    duration = sum(total["duration_us"] for total in matches)
                    if aggregation == "mean":
                        duration /= len(traces)
                    samples[repeat] = duration
            # Invocations are per repetition, so that runs with different numbers
            # of repetitions can still be compared.
            first = next(iter(groups))
            complete = len(samples) == len(groups)
            rows.append(
                {
                    "run": run,
                    "test": test["name"],
                    "duration_us": median(samples.values()) if complete else None,
                    "samples_us": samples,
                    "repeats": len(groups),
                    "invocations": len(groups[first]),
                    "matched_invocations": len(matched[first]),
                    "count": sum(total["count"] for total in matched[first]),
                }
            )
    return rows


def gpu_measurements(summaries, span="Execute"):
    """Measure GPU time per test from the offloader's GPU timestamps.

    `span` is one of the offloader's spans: "Setup" (uploads), "Execute" (the
    dispatch or draw), "Readback" or "Total". Rows have the same shape as
    measurements(). A test's value is missing unless every runtime invocation
    in every repetition reported the span.
    """
    rows = []
    for run, summary in summaries.items():
        for test in summary["tests"]:
            groups = repetitions(
                trace for trace in test["traces"] if trace["kind"] == "runtime"
            )
            if not groups:
                continue
            samples, matched = {}, {}
            for repeat, traces in groups.items():
                values = [
                    trace["gpu_timings"]["spans_us"][span]
                    for trace in traces
                    if span in (trace.get("gpu_timings") or {}).get("spans_us", {})
                ]
                matched[repeat] = len(values)
                if values and len(values) == len(traces):
                    samples[repeat] = sum(values)
            first = next(iter(groups))
            complete = len(samples) == len(groups)
            rows.append(
                {
                    "run": run,
                    "test": test["name"],
                    "duration_us": median(samples.values()) if complete else None,
                    "samples_us": samples,
                    "repeats": len(groups),
                    "invocations": len(groups[first]),
                    "matched_invocations": matched[first],
                    "count": matched[first],
                }
            )
    return rows


def common_tests(rows, runs, require_equal_invocations=True):
    """Return a single comparable test cohort shared by every selected run."""
    tests = defaultdict(dict)
    for row in rows:
        tests[row["test"]][row["run"]] = row
    common = []
    for name, entries in sorted(tests.items()):
        if any(
            run not in entries or entries[run]["duration_us"] is None for run in runs
        ):
            continue
        counts = {entries[run]["invocations"] for run in runs}
        if not require_equal_invocations or len(counts) == 1:
            common.append(name)
    return common


def coverage_summary(summaries, rows, cohort):
    """Count unavailable measurements against the union of known test names."""
    known = {
        test["name"] for summary in summaries.values() for test in summary["tests"]
    }
    measured = defaultdict(dict)
    for row in rows:
        measured[row["run"]][row["test"]] = row
    coverage = []
    for run, summary in summaries.items():
        present = {test["name"] for test in summary["tests"]}
        entries = measured[run]
        available = sum(row["duration_us"] is not None for row in entries.values())
        coverage.append(
            {
                "run": run,
                "known_tests": len(known),
                "tests_in_summary": len(present),
                "missing_tests": len(known - present),
                "no_invocations": len(present - entries.keys()),
                "incomplete_measurements": len(entries) - available,
                "unavailable_tests": len(known) - available,
                "available_tests": available,
                "available_but_excluded": available - len(cohort),
                "compared_tests": len(cohort),
            }
        )
    return coverage


def performance_summary(rows, runs, cohort, baseline):
    """Compare totals and equally weighted test ratios over shared cohorts."""
    runs = list(runs)
    if baseline not in runs:
        raise ValueError("baseline must name a selected run")
    if not cohort:
        raise ValueError("No complete common tests")
    included = set(cohort)
    timings = {run: {} for run in runs}
    for row in rows:
        if row["run"] in timings and row["test"] in included:
            timings[row["run"]][row["test"]] = row["duration_us"]
    positive = [
        test for test in cohort
        if all(timings[run][test] > 0 for run in runs)
    ]
    baseline_total = math.fsum(timings[baseline][test] for test in cohort)
    result = []
    for run in runs:
        durations = [timings[run][test] for test in cohort]
        total = math.fsum(durations)
        ratio = total / baseline_total if baseline_total > 0 else math.nan
        geomean = (
            math.exp(math.fsum(
                math.log(timings[run][test]) - math.log(timings[baseline][test])
                for test in positive
            ) / len(positive))
            if positive else math.nan
        )
        result.append({
            "run": run,
            "compared_tests": len(cohort),
            "sum_metric_ms": total / 1000,
            "median_test_ms": median(durations) / 1000,
            "delta_ms": (total - baseline_total) / 1000,
            "ratio": ratio,
            "delta_pct": (ratio - 1) * 100,
            "geomean_tests": len(positive),
            "geomean_ratio": geomean,
            "geomean_delta_pct": (geomean - 1) * 100,
        })
    return result


def shader_counters(summaries):
    """Flatten integer counters without adding function counts to shader totals."""
    rows = []
    for run, summary in summaries.items():
        for test in summary["tests"]:
            outputs = set()
            for shader in test.get("shader_stats", []):
                output = shader["output"]
                context = f"{run}: {test['name']}: {output}"
                if output in outputs:
                    raise ValueError(f"{context}: duplicate shader output")
                outputs.add(output)
                stats = shader["stats"]
                functions = stats.get("functions", [])
                if not isinstance(functions, list):
                    raise ValueError(f"{context}: expected a functions list")
                entries = [("", stats)]
                names = set()
                for function in functions:
                    name = function.get("name") if isinstance(function, dict) else None
                    if not isinstance(name, str) or not name or name in names:
                        raise ValueError(f"{context}: expected unique function names")
                    names.add(name)
                    entries.append((name, function))
                for function, counters in entries:
                    for counter, value in counters.items():
                        if not counter.endswith("_count"):
                            continue
                        if (
                            isinstance(value, bool)
                            or not isinstance(value, int)
                            or value < 0
                        ):
                            raise ValueError(
                                f"{context}: {function or 'shader'}: {counter}: "
                                "expected a nonnegative integer counter"
                            )
                        rows.append({
                            "run": run,
                            "test": test["name"],
                            "output": output,
                            "function": function,
                            "counter": counter,
                            "value": value,
                        })
    return rows


def counter_comparisons(summaries, rows, baseline):
    """Compare complete test totals over identical shader outputs in every run."""
    if baseline not in summaries:
        raise ValueError("baseline must name a selected run")
    outputs = {
        run: {
            test["name"]: {shader["output"] for shader in test.get("shader_stats", [])}
            for test in summary["tests"]
        }
        for run, summary in summaries.items()
    }
    values = {}
    counters = defaultdict(set)
    for row in rows:
        if row["function"]:
            continue
        values[row["run"], row["test"], row["output"], row["counter"]] = row["value"]
        counters[row["test"]].add(row["counter"])
    result = []
    for test, names in sorted(counters.items()):
        shaders = outputs[baseline].get(test, set())
        if not shaders or any(
            entries.get(test, set()) != shaders for entries in outputs.values()
        ):
            continue
        for counter in sorted(names):
            if any(
                (run, test, shader, counter) not in values
                for run in summaries for shader in shaders
            ):
                continue
            totals = {
                run: sum(values[run, test, shader, counter] for shader in shaders)
                for run in summaries
            }
            base = totals[baseline]
            for run, total in totals.items():
                if run == baseline:
                    continue
                result.append({
                    "run": run,
                    "test": test,
                    "counter": counter,
                    "shaders": len(shaders),
                    "baseline_value": base,
                    "change_value": total,
                    "delta": total - base,
                    "delta_pct": (total / base - 1) * 100 if base else math.nan,
                })
    return result


def command_step(run, trace):
    command = trace.get("command", {})
    return command.get("output") or f"[unmatched] {run}: {trace['path']}"


def trace_commands(summaries, test_name, kind):
    """Expose the provenance and logical output of each recorded invocation."""
    rows = []
    for run, summary in summaries.items():
        for test in summary["tests"]:
            if test["name"] != test_name:
                continue
            # Every repetition runs the same commands, so show the first.
            groups = repetitions(t for t in test["traces"] if t["kind"] == kind)
            for trace in next(iter(groups.values()), []):
                command = trace.get("command", {})
                rows.append({
                    "run": run,
                    "step": command_step(run, trace),
                    "path": trace["path"],
                    "argv": command.get("argv"),
                    "cwd": command.get("cwd"),
                    "identified": bool(command.get("output")),
                })
    return rows


def probe_details(summaries, test_name, kind, separate_commands=False):
    """Aggregate full probe paths, optionally keeping command outputs separate.

    Durations and counts are means over the suite's repetitions.
    """
    rows = []
    for run, summary in summaries.items():
        nodes = {}

        def add(source, path, node):
            row = nodes.setdefault(
                (step, source, path),
                {
                    "run": run,
                    **({"step": step} if separate_commands else {}),
                    "source": source,
                    "path": path,
                    "duration_us": 0,
                    "count": 0,
                },
            )
            row["duration_us"] += node["duration_us"] / repeats
            row["count"] += node["count"] / repeats

        def visit(children, parents=()):
            for node in children:
                path = (*parents, canonical_probe(node["name"], kind))
                add("events", path, node)
                visit(node["children"], path)

        for test in summary["tests"]:
            if test["name"] != test_name:
                continue
            traces = [trace for trace in test["traces"] if trace["kind"] == kind]
            repeats = len(repetitions(traces)) or 1
            for trace in traces:
                step = command_step(run, trace) if separate_commands else None
                for total in trace["totals"]:
                    add("totals", (canonical_probe(total["name"], kind),), total)
                for thread in trace["threads"]:
                    visit(thread["probes"])
        rows.extend(nodes[key] for key in sorted(nodes))
    return rows
