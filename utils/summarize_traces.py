#!/usr/bin/env python3
"""Collect selected timing probes and shader statistics from lit test outputs."""

import argparse
import json
import math
import os
import sys
import tempfile
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path


DEFAULT_PROBES = (
    "Compile",
    "Compile Action",
    "ExecuteCompiler",
    "Frontend",
    "Backend",
    "Optimizer",
    "OptModule",
    "CodeGenPasses",
    "Offloader",
    "InitializeDevices",
    "InitializeBackend",
    "LoadPipeline",
    "LoadShaders",
    "ExecuteProgram",
    "CreateResources",
    "CreatePipeline",
    "ConvertShader",
    "PrepareCommands",
    "PrepareAccelerationStructures",
    "Submit",
    "SubmitUploads",
    "SubmitExecution",
    "WaitForCompletion",
    "Readback",
    "Cleanup",
    "VerifyResults",
    "VerifyResult",
    "WriteOutput",
)
PROFILE_SUFFIX = ".tmp.profiles"
STATS_SUFFIX = ".stats.json"


@dataclass
class Span:
    name: str
    pid: int
    tid: int
    start: float
    end: float
    order: int


def load_json(path):
    try:
        with path.open(encoding="utf-8") as stream:
            return json.load(stream)
    except (ValueError, UnicodeError) as error:
        raise ValueError(f"{path}: {error}") from error


def load_probes(path):
    if path is None:
        return set(DEFAULT_PROBES)
    probes = load_json(path)
    if not isinstance(probes, list) or not probes or any(
        not isinstance(name, str) or not name or name.startswith("Total ")
        for name in probes
    ):
        raise ValueError(
            f"{path}: expected a nonempty JSON list of probe names "
            "without the 'Total ' prefix"
        )
    return set(probes)


def number(value, description, nonnegative=False):
    if (
        isinstance(value, bool)
        or not isinstance(value, (int, float))
        or not math.isfinite(value)
        or (nonnegative and value < 0)
    ):
        requirement = (
            "a finite nonnegative number" if nonnegative else "a finite number"
        )
        raise ValueError(f"{description}: expected {requirement}")
    return value


def thread_key(event):
    result = []
    for field in ("pid", "tid"):
        value = event.get(field)
        if isinstance(value, bool) or not isinstance(value, int):
            raise ValueError(f"event {field}: expected an integer")
        result.append(value)
    return tuple(result)


def collect_spans(events, probes):
    spans = []
    edges = []
    totals = {}
    for index, event in enumerate(events):
        if not isinstance(event, dict):
            raise ValueError(f"event {index}: expected an object")
        name = event.get("name")
        phase = event.get("ph")
        if name is not None and not isinstance(name, str):
            raise ValueError(f"event {index}: expected a string name")
        if phase == "X" and isinstance(name, str) and name.startswith("Total "):
            name = name[len("Total ") :]
            if name not in probes:
                continue
            duration = number(event.get("dur"), "total duration", nonnegative=True)
            arguments = event.get("args")
            count = arguments.get("count") if isinstance(arguments, dict) else None
            if isinstance(count, bool) or not isinstance(count, int) or count < 0:
                raise ValueError(f"Total {name}: expected a nonnegative integer count")
            total = totals.setdefault(
                name, {"name": name, "count": 0, "duration_us": 0}
            )
            total["count"] += count
            total["duration_us"] += duration
        elif phase == "X" and name in probes:
            pid, tid = thread_key(event)
            start = number(event.get("ts"), "event timestamp")
            duration = number(event.get("dur"), "event duration", nonnegative=True)
            spans.append(Span(name, pid, tid, start, start + duration, index))
        elif phase in ("B", "E") or (phase in ("b", "e") and name in probes):
            pid, tid = thread_key(event)
            start = number(event.get("ts"), "event timestamp")
            if phase in ("b", "e"):
                identity = event.get("id")
                if isinstance(identity, bool) or not isinstance(identity, (int, str)):
                    raise ValueError("async event id: expected an integer or string")
                category = event.get("cat", "")
                if not isinstance(category, str):
                    raise ValueError("async event category: expected a string")
                key = (pid, tid, category, identity, name)
            else:
                key = (pid, tid)
            edges.append((start, index, key, event))

    pending = defaultdict(list)
    for timestamp, index, key, event in sorted(edges, key=lambda edge: edge[:2]):
        if event["ph"] in ("B", "b"):
            if not isinstance(event.get("name"), str):
                raise ValueError("begin event: expected a probe name")
            pending[key].append((timestamp, index, event))
            continue
        if not pending[key]:
            raise ValueError(f"unmatched end event for {event.get('name', key)!r}")
        start, order, begin = pending[key].pop()
        name = begin["name"]
        if event.get("name", name) != name:
            raise ValueError(f"end event does not match begin event {name!r}")
        if name in probes:
            spans.append(
                Span(name, begin["pid"], begin["tid"], start, timestamp, order)
            )
    for entries in pending.values():
        if entries:
            raise ValueError(f"unmatched begin event for {entries[-1][2]['name']!r}")
    return spans, [totals[name] for name in sorted(totals)]


def probe_tree(spans):
    roots = {}
    stack = []
    # LLVM emits complete events in completion order. For identical intervals,
    # later entries are the enclosing scopes.
    for span in sorted(spans, key=lambda span: (span.start, -span.end, -span.order)):
        while stack and (
            span.start >= stack[-1][0].end or span.end > stack[-1][0].end
        ):
            stack.pop()
        children = stack[-1][1]["children"] if stack else roots
        node = children.setdefault(
            span.name,
            {"name": span.name, "count": 0, "duration_us": 0, "children": {}},
        )
        node["count"] += 1
        node["duration_us"] += span.end - span.start
        stack.append((span, node))

    def serialize(children):
        return [
            {
                **children[name],
                "children": serialize(children[name]["children"]),
            }
            for name in sorted(children)
        ]

    return serialize(roots)


def summarize_trace(path, probes):
    data = load_json(path)
    try:
        if not isinstance(data, dict) or not isinstance(data.get("traceEvents"), list):
            raise ValueError("expected an object containing a traceEvents list")
        spans, totals = collect_spans(data["traceEvents"], probes)
        threads = defaultdict(list)
        for span in spans:
            threads[span.pid, span.tid].append(span)
        return {
            "threads": [
                {"pid": pid, "tid": tid, "probes": probe_tree(threads[pid, tid])}
                for pid, tid in sorted(threads)
            ],
            "totals": totals,
        }
    except (ValueError, OverflowError) as error:
        raise ValueError(f"{path}: {error}") from error


def command_metadata(trace):
    path = trace.with_name("command.json")
    if not path.exists():
        return {}
    command = load_json(path)
    if (
        not isinstance(command, dict)
        or not isinstance(command.get("argv"), list)
        or not command["argv"]
        or any(not isinstance(argument, str) for argument in command["argv"])
        or not isinstance(command.get("cwd"), str)
        or not command["cwd"]
        or (
            command.get("output") is not None
            and (not isinstance(command["output"], str) or not command["output"])
        )
    ):
        raise ValueError(f"{path}: expected command argv, cwd, and optional output")
    return {"command": command}


def gpu_timings(trace):
    """The offloader's -gpu-timings output next to a runtime trace, if any."""
    path = trace.with_name("gpu_timings.json")
    if not path.exists():
        return {}
    data = load_json(path)
    try:
        if not isinstance(data, dict) or not isinstance(data.get("spans_us"), dict):
            raise ValueError("expected an object containing a spans_us object")
        spans = {
            str(name): number(value, f"GPU span {name!r}", nonnegative=True)
            for name, value in data["spans_us"].items()
        }
    except (ValueError, OverflowError) as error:
        raise ValueError(f"{path}: {error}") from error
    result = {"spans_us": spans}
    for key in ("api", "device", "driver_version"):
        if isinstance(data.get(key), str):
            result[key] = data[key]
    if isinstance(data.get("timestamp_frequency_hz"), (int, float)):
        result["timestamp_frequency_hz"] = data["timestamp_frequency_hz"]
    return {"gpu_timings": result}


def test_name(directory, name, root):
    parents = (
        directory.relative_to(root).parts
        if directory == root or root in directory.parents
        else ()
    )
    if parents and parents[-1] == "Output":
        parents = parents[:-1]
    return "/".join((*parents, name))


def stats_location(path, root):
    for artifact in reversed((path, *path.parents)):
        if artifact != root and root not in artifact.parents:
            continue
        name, marker, suffix = artifact.name.rpartition(".tmp")
        if not marker or not name or (suffix and suffix[0] not in "._-"):
            continue
        relative = path.relative_to(artifact.parent).as_posix()
        output = "%t" + relative[len(name + ".tmp") : -len(STATS_SUFFIX)]
        return test_name(artifact.parent, name, root), output
    return None


def summarize_directory(root, probes, output):
    if not root.is_dir():
        raise ValueError(f"trace directory does not exist: {root}")
    tests = defaultdict(lambda: {"traces": [], "shader_stats": []})
    for path in sorted(root.rglob("trace.json")):
        profile_dir = path.parent.parent
        kind = path.parent.name.split("-", 1)[0]
        if not profile_dir.name.endswith(PROFILE_SUFFIX) or kind not in (
            "compile",
            "runtime",
        ):
            continue
        if output is not None and output.resolve() in (
            path.resolve(),
            path.with_name("command.json").resolve(),
            path.with_name("gpu_timings.json").resolve(),
        ):
            raise ValueError(f"output would overwrite an input trace: {path}")
        name = test_name(
            profile_dir.parent, profile_dir.name[: -len(PROFILE_SUFFIX)], root
        )
        tests[name]["traces"].append(
            {
                "path": path.relative_to(root).as_posix(),
                "kind": kind,
                **command_metadata(path),
                **(gpu_timings(path) if kind == "runtime" else {}),
                **summarize_trace(path, probes),
            }
        )
    for path in sorted(root.rglob("*" + STATS_SUFFIX)):
        location = stats_location(path, root)
        if location is None:
            continue
        if output is not None and path.resolve() == output.resolve():
            raise ValueError(f"output would overwrite input shader statistics: {path}")
        data = load_json(path)
        if not isinstance(data, dict):
            raise ValueError(f"{path}: expected a shader statistics object")
        name, shader = location
        tests[name]["shader_stats"].append({
            "path": path.relative_to(root).as_posix(),
            "output": shader,
            "stats": data,
        })
    if not tests:
        raise ValueError(f"no lit profiling traces or shader statistics found in {root}")
    return {
        "probes": sorted(probes),
        "tests": [{"name": name, **tests[name]} for name in sorted(tests)],
    }


def write_json(result, destination):
    if destination is None:
        json.dump(result, sys.stdout, indent=2, allow_nan=False)
        sys.stdout.write("\n")
        return
    temporary = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w", encoding="utf-8", dir=destination.parent, delete=False
        ) as stream:
            temporary = Path(stream.name)
            json.dump(result, stream, indent=2, allow_nan=False)
            stream.write("\n")
        os.replace(temporary, destination)
    finally:
        if temporary is not None and temporary.exists():
            temporary.unlink()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="directory to search recursively")
    parser.add_argument(
        "--probes",
        type=Path,
        metavar="FILE",
        help="JSON list of exact probe names (default: coarse compiler/runtime phases)",
    )
    parser.add_argument(
        "-o",
        "--output",
        type=Path,
        metavar="FILE",
        help="write JSON to FILE (default: stdout)",
    )
    args = parser.parse_args()
    try:
        probes = load_probes(args.probes)
        result = summarize_directory(args.directory.resolve(), probes, args.output)
        write_json(result, args.output)
    except (ValueError, OSError) as error:
        parser.exit(1, f"error: {error}\n")


if __name__ == "__main__":
    main()
