#!/usr/bin/env python3
"""Run offload-test-suite configurations with profiling and summarize the results.

Expects an LLVM build tree configured with OFFLOADTEST_ENABLE_PROFILING=ON and
OFFLOADTEST_SHADER_ANALYZER. For each requested suite this writes to the output
directory:

  <suite>.profile       output of summarize_traces.py for every repetition, with
                        each trace marked by the repetition it came from
  <suite>.lit.json      lit's own results, since profiles don't record outcomes.
                        A test only counts as passing if it passed every time.
  run.json              source revisions, the C++ compilers that built them,
                        hashes of the compiler binaries tested, device list and
                        per-suite status

By default only the tests in test/Profiling run, since that corpus was written to
be measured, and each runs several times so that timings can use the median. The
suites take turns, so that the machine slowing down partway through affects each
of them equally.

Test failures are reported but don't fail the run, because the remaining tests
still produce useful profiles. A suite that yields no profile does fail it.
"""

import argparse
import hashlib
import json
import os
import platform
import re
import shutil
import subprocess
import sys
import tempfile
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

# Profile name -> lit suite.
SUITES = {
    "dxc-d3d12": "d3d12",
    "clang-d3d12": "clang-d3d12",
    "dxc-vk": "vk",
    "clang-vk": "clang-vk",
}
FAILURES = ("FAIL", "XPASS", "TIMEOUT", "UNRESOLVED")
# What each compiler is normally built from, as the workflow's repository and ref
# inputs. Anything else is an experiment, which only runs that compiler's suites.
TRACKED = {
    "llvm": ("llvm/llvm-project", "main"),
    "dxc": ("microsoft/DirectXShaderCompiler", "main"),
}
COMPILER = {"clang": "llvm", "dxc": "dxc"}  # Suite prefix -> source.
# Directory of the suite's tests to run by default. ALL_TESTS runs everything.
DEFAULT_TESTS = "Profiling"
ALL_TESTS = "all"
DEFAULT_REPEATS = 5
SUMMARIZE = Path(__file__).resolve().with_name("summarize_traces.py")


class SuiteError(Exception):
    pass


def requested_sources():
    """Return what the workflow was asked to build, as {"LLVM_REPO": ...}."""
    keys = [f"{name.upper()}_{part}" for name in TRACKED for part in ("REPO", "REF")]
    return {key: os.environ.get(key) for key in keys}


def experiment(requested):
    """Return {source: (repository, ref)} for the compilers that aren't the usual ones."""
    changed = {}
    for name, usual in TRACKED.items():
        source = tuple(
            requested.get(f"{name.upper()}_{part}") or default
            for part, default in zip(("REPO", "REF"), usual)
        )
        if source != usual:
            changed[name] = source
    return changed


def default_suites(requested):
    changed = experiment(requested)
    return [s for s in SUITES if not changed or COMPILER[s.split("-")[0]] in changed]


def clear_outputs(suite_dir):
    """Remove earlier traces, which would otherwise be counted a second time."""
    for path in sorted(suite_dir.rglob("Output")):
        if path.is_dir():
            shutil.rmtree(path)


def suite_directory(name, args):
    suite_dir = args.build_dir / "tools" / "OffloadTest" / "test" / SUITES[name]
    if not (suite_dir / "lit.site.cfg.py").is_file():
        raise SuiteError(f"{SUITES[name]} is not configured in this build")
    return suite_dir


def run_once(name, args, repeat, work):
    """Run a suite once. Returns lit's results and the summarized profile."""
    suite_dir = suite_directory(name, args)
    clear_outputs(suite_dir)

    results = work / f"{name}.{repeat}.lit.json"
    profile = work / f"{name}.{repeat}.profile"
    command = [
        sys.executable,
        str(args.build_dir / "bin" / "llvm-lit.py"),
        "-v",
        f"-j{args.jobs}",
        f"--output={results}",
    ]
    if not Path(command[1]).is_file():  # The suffix is only used on Windows.
        command[1] = str(args.build_dir / "bin" / "llvm-lit")
    if args.filter:
        command.append(f"--filter={args.filter}")
    # lit maps a directory of the build tree to the same one in the sources, even
    # though the build tree doesn't have it until the tests have run.
    tests = suite_dir if args.tests == ALL_TESTS else suite_dir / args.tests
    status = subprocess.run([*command, str(tests)]).returncode
    # lit exits with 1 for test failures and 2 when it couldn't run the suite,
    # which includes finding no tests.
    if status not in (0, 1) or not results.is_file():
        raise SuiteError(
            f"lit could not run the tests in {args.tests} (exit code {status})"
        )
    summarize = [sys.executable, str(SUMMARIZE), str(suite_dir), "-o", str(profile)]
    if subprocess.run(summarize).returncode:
        raise SuiteError("summarize_traces.py failed")
    with results.open(encoding="utf-8") as stream:
        lit = json.load(stream)
    with profile.open(encoding="utf-8") as stream:
        return lit, json.load(stream)


def merge_lit(passes):
    """Combine lit's results, so that a test only passes if it always passed."""
    tests = {}
    for lit in passes:
        for test in lit["tests"]:
            tests.setdefault(test["name"], []).append(test)
    merged = []
    for name, entries in tests.items():
        codes = [entry["code"] for entry in entries]
        # Keep a failure's output, since that's what someone will want to read.
        entry = next((e for e in entries if e["code"] in FAILURES), entries[0])
        if len(entries) < len(passes) and entry["code"] not in FAILURES:
            entry = {**entry, "code": "UNRESOLVED"}  # It didn't run every time.
        merged.append({**entry, "repeat_codes": codes})
    return {**passes[0], "tests": merged}


def merge_profiles(profiles):
    """Combine profiles, marking each trace with the repetition it came from.

    Shader statistics describe the compiler's output, which is the same each
    time, so they come from a single repetition.
    """
    tests = {}
    for repeat, profile in enumerate(profiles):
        for test in profile["tests"]:
            entry = tests.setdefault(
                test["name"], {"name": test["name"], "traces": [], "shader_stats": []}
            )
            entry["traces"] += [{**trace, "repeat": repeat} for trace in test["traces"]]
            if not entry["shader_stats"]:
                entry["shader_stats"] = test["shader_stats"]
    return {
        "probes": profiles[0]["probes"],
        "repeats": len(profiles),
        "tests": [tests[name] for name in sorted(tests)],
    }


def finish_suite(name, args, passes):
    """Write a suite's combined results and return its status for run.json."""
    lit = merge_lit([lit for lit, _ in passes])
    profile = merge_profiles([profile for _, profile in passes])
    write_run(args.output_dir / f"{name}.lit.json", lit)
    write_run(args.output_dir / f"{name}.profile", profile)
    tests = lit["tests"]
    kinds = Counter(t["kind"] for test in profile["tests"] for t in test["traces"])
    return {
        "lit": dict(sorted(Counter(test["code"] for test in tests).items())),
        "failed_tests": sorted(t["name"] for t in tests if t["code"] in FAILURES),
        # Tests that passed some of the time are failures too, but worth knowing.
        "flaky_tests": sorted(
            t["name"] for t in tests if len(set(t["repeat_codes"])) > 1
        ),
        "repeats": len(passes),
        "profiled_tests": len(profile["tests"]),
        "compile_traces": kinds["compile"],
        "runtime_traces": kinds["runtime"],
        "shader_stats": sum(len(test["shader_stats"]) for test in profile["tests"]),
    }


def missing_data(result):
    expected = ("compile_traces", "runtime_traces", "shader_stats")
    return [key.replace("_", " ") for key in expected if not result[key]]


def revision(path):
    def git(*arguments):
        # Git refuses to read a checkout that another account owns, which happens
        # when a runner changes accounts. actions/checkout only allows it for its
        # own step, so allow it here too.
        result = subprocess.run(
            ["git", "-c", "safe.directory=*", "-C", str(path), *arguments],
            capture_output=True,
            text=True,
        )
        if result.returncode:
            sys.exit(f"::error::Can't read the revision of {path}: {result.stderr.strip()}")
        return result.stdout.strip()

    return {
        "url": git("remote", "get-url", "origin"),
        "sha": git("rev-parse", "HEAD"),
        "commit_time": git("log", "-1", "--format=%cI"),
    }


def cxx_compiler(build_dir):
    """Return the C++ compiler that CMake used for a build, since it affects timings."""
    found = sorted(
        build_dir.glob("CMakeFiles/*/CMakeCXXCompiler.cmake"),
        key=lambda path: path.stat().st_mtime,
    )
    if not found:
        return None
    text = found[-1].read_text(encoding="utf-8", errors="replace")
    settings = dict(re.findall(r'^set\(CMAKE_CXX_(\w+) "([^"]*)"\)', text, re.M))
    return {
        "name": Path(settings.get("COMPILER", "")).stem,
        "id": settings.get("COMPILER_ID"),
        "version": settings.get("COMPILER_VERSION"),
    }


def cxx_compilers(build_dir):
    compilers = {"llvm": cxx_compiler(build_dir)}
    cache = build_dir / "CMakeCache.txt"
    if cache.is_file():
        text = cache.read_text(encoding="utf-8", errors="replace")
        dxc = re.search(r"^DXC_DIR:\w+=(.+)$", text, re.M)
        if dxc:  # The bin directory of a DXC build.
            compilers["dxc"] = cxx_compiler(Path(dxc[1].strip()).parent)
    return compilers


# The files that do the compiling for each compiler, in the order the site shows
# them. clang-dxc is a copy of clang on Windows; DXC's driver is a thin wrapper
# around dxcompiler, and dxil is the validator that signs DirectX shaders.
BINARIES = {
    "llvm": ("clang-dxc", "clang"),
    "dxc": ("dxcompiler", "dxc", "dxil"),
}


def file_hash(path):
    digest = hashlib.sha256()
    with open(path, "rb") as stream:
        for block in iter(lambda: stream.read(1 << 20), b""):
            digest.update(block)
    return digest.hexdigest()


def compiler_binaries(build_dir):
    """SHA-256 of each compiler binary, so a run shows when a build changed even
    though its source didn't."""
    dirs = {"llvm": build_dir / "bin"}
    cache = build_dir / "CMakeCache.txt"
    if cache.is_file():
        dxc = re.search(r"^DXC_DIR:\w+=(.+)$",
                        cache.read_text(encoding="utf-8", errors="replace"), re.M)
        if dxc:
            dirs["dxc"] = Path(dxc[1].strip())
    result = {}
    for name, directory in dirs.items():
        found = {}
        for stem in BINARIES[name]:
            for suffix in (".exe", ".dll", ""):
                path = directory / (stem + suffix)
                if path.is_file():
                    found[path.name] = {"sha256": file_hash(path), "bytes": path.stat().st_size}
                    break
        if found:
            result[name] = found
    return result


def devices(build_dir):
    try:
        result = subprocess.run(
            [str(build_dir / "bin" / "api-query")], capture_output=True, text=True
        )
    except OSError:
        return None  # Each suite reports this itself, since lit needs it too.
    return result.stdout if result.returncode == 0 else None


def write_run(path, run):
    path.write_text(json.dumps(run, indent=2) + "\n", encoding="utf-8")


def report(run):
    """Print a table, and add it to the GitHub job summary when there is one."""
    lines = [
        f"### {run['machine']}",
        "",
        f"Tests in `{run['tests']}`, each run {run['repeats']} times.",
        "",
        "| Suite | Passed | Failed | Profiled tests | Compile | Runtime | Shader stats |",
        "|---|--:|--:|--:|--:|--:|--:|",
    ]
    details = []
    for name, result in run["suites"].items():
        if "error" in result:
            lines.append(f"| {name} | **{result['error']}** | | | | | |")
            print(f"::error title={name}::{result['error']}")
            continue
        failed = result["failed_tests"]
        lines.append(
            f"| {name} | {result['lit'].get('PASS', 0)} | {len(failed)} "
            f"| {result['profiled_tests']} | {result['compile_traces']} "
            f"| {result['runtime_traces']} | {result['shader_stats']} |"
        )
        flaky = result.get("flaky_tests", [])
        if flaky:
            print(f"::warning title={name}::{len(flaky)} tests passed only some of the time")
        if failed:
            print(f"::warning title={name}::{len(failed)} tests failed")
            details += ["", f"<details><summary>{name} failures</summary>", ""]
            details += [f"- `{test}`" for test in failed]
            details += ["", "</details>"]
    text = "\n".join([*lines, *details]) + "\n"
    print(text)
    if os.environ.get("GITHUB_STEP_SUMMARY"):
        with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as stream:
            stream.write(text)


def main():
    parser = argparse.ArgumentParser(
        description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter
    )
    parser.add_argument("--build-dir", type=Path, required=True, help="LLVM build tree")
    parser.add_argument("--output-dir", type=Path, required=True)
    parser.add_argument(
        "--suite", action="append", choices=SUITES, help="repeatable (default: all, or those an experiment affects)"
    )
    parser.add_argument(
        "-j", "--jobs", type=int, default=1, help="parallel tests (default: 1)"
    )
    parser.add_argument(
        "--tests",
        default=DEFAULT_TESTS,
        help=f"directory of the test suite to run, or {ALL_TESTS!r} for every test "
        f"(default: {DEFAULT_TESTS})",
    )
    parser.add_argument(
        "--repeat",
        type=int,
        default=DEFAULT_REPEATS,
        help=f"times to run each suite (default: {DEFAULT_REPEATS})",
    )
    parser.add_argument("--filter", help="only run tests matching this regex")
    parser.add_argument("--machine", default=platform.node())
    parser.add_argument(
        "--source",
        action="append",
        default=[],
        metavar="NAME=PATH",
        help="checkout whose revision to record (repeatable)",
    )
    args = parser.parse_args()
    args.tests = args.tests.strip().strip("/\\") or DEFAULT_TESTS
    if any(part in (".", "..") for part in re.split(r"[/\\]", args.tests)):
        parser.error("--tests must be a directory inside the test suite")
    if args.repeat < 1:
        parser.error("--repeat must be at least 1")
    args.build_dir = args.build_dir.resolve()
    args.output_dir = args.output_dir.resolve()
    args.output_dir.mkdir(parents=True, exist_ok=True)

    requested = requested_sources()
    run = {
        "machine": args.machine,
        "host": platform.node(),
        "started": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "github_run_id": os.environ.get("GITHUB_RUN_ID"),
        "jobs": args.jobs,
        "tests": args.tests,
        # publish_profiles.py leaves out other selections, like filtered runs.
        "default_tests": args.tests == DEFAULT_TESTS,
        "repeats": args.repeat,
        "filter": args.filter,
        # publish_profiles.py uses this to keep experiments out of the history.
        "requested": requested,
        "sources": {
            name: revision(path)
            for name, path in (source.split("=", 1) for source in args.source)
        },
        "cxx_compilers": cxx_compilers(args.build_dir),
        "compiler_binaries": compiler_binaries(args.build_dir),
        "devices": devices(args.build_dir),
        "suites": {},
    }
    suites = args.suite or default_suites(requested)
    write_run(args.output_dir / "run.json", run)  # In case the job is stopped.
    passes = {name: [] for name in suites}
    errors = {}
    with tempfile.TemporaryDirectory() as work:
        for repeat in range(args.repeat):
            for name in suites:
                if name in errors:
                    continue
                print(f"::group::{name} ({repeat + 1} of {args.repeat})", flush=True)
                try:
                    passes[name].append(run_once(name, args, repeat, Path(work)))
                except (SuiteError, OSError, ValueError) as error:
                    errors[name] = str(error)
                print("::endgroup::", flush=True)
    for name in suites:
        try:
            if name in errors:
                raise SuiteError(errors[name])
            result = finish_suite(name, args, passes[name])
            missing = missing_data(result)
            if missing and not args.filter:
                result["error"] = "no " + " or ".join(missing)
        except (SuiteError, OSError, ValueError, KeyError) as error:
            result = {"error": str(error)}
        run["suites"][name] = result
    write_run(args.output_dir / "run.json", run)
    report(run)
    return any("error" in result for result in run["suites"].values())


if __name__ == "__main__":
    sys.exit(main())
