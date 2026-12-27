#!/usr/bin/env python3
"""Generate made-up profiles, publish them, and serve the result for local previews.

The profiles go through publish_profiles.py, so a preview exercises the same
format as production.
"""

import argparse
import json
import math
import random
import shutil
import tempfile
from datetime import datetime, timedelta, timezone
from functools import partial
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from publish_profiles import COUNTERS, SUITES, add_runs

GROUPS = {
    "Basic": ["Mandelbrot", "MatrixElementAccess", "SmoothstepVector", "StructuredBuffer"],
    "Feature/HLSLLib": ["abs.32", "clamp.fp16", "cross.32", "lerp.fp64", "msad4", "pow.32"],
    "Feature/ResourceArrays": ["array-global", "unbounded-array", "nested-index"],
    "Feature/Textures": ["Texture2D.Load", "Texture2D.Sample", "TextureCube.Gather"],
    "Graphics": ["SimpleTriangle", "MultipleViewports", "BarycentricCoords"],
    "Graphics/MeshShaders": ["SimpleMesh", "AmplificationCull"],
    "WaveOps": ["WaveActiveMax.fp32", "WaveActiveSum.int32", "WavePrefixSum.int64"],
}
TESTS = [f"{group}/{name}.test" for group, names in GROUPS.items() for name in names]
DAY = 2  # runs
SOURCES = {
    "llvm": "https://github.com/llvm/llvm-project",
    "dxc": "https://github.com/microsoft/DirectXShaderCompiler",
    "offload-test-suite": "https://github.com/llvm/offload-test-suite",
    "dxil-tools": "https://github.com/llvm-beanz/dxil-tools",
}
DEVICES = """Host:
  Operating System: "Windows"
  OS Version: "10.0.26300"
  Architecture: "arm64"
Devices:
- API: DirectX
  Description: Sample GPU
  Driver: DirectX
  Driver Version: "{driver}"
- API: DirectX
  Description: Microsoft Basic Render Driver
  Driver: DirectX
  Driver Version: "10.0.26100.10248"
- API: Vulkan
  Description: Sample GPU
  Driver: Sample Vulkan Driver
  Driver Version: "Driver Build: {driver}\\nCompiler Version: E031.52.08.00\\n"
"""


def trace(kind, totals, gpu=None):
    result = {
        "path": "sample",
        "kind": kind,
        "threads": [],
        "totals": [
            {"name": name, "count": 1, "duration_us": max(1, round(value))}
            for name, value in totals.items()
        ],
    }
    if gpu:
        result["gpu_timings"] = {"spans_us": {k: round(v, 3) for k, v in gpu.items()}}
    return result


def sample_runs(root, count):
    rng = random.Random(1)
    now = datetime.now(timezone.utc).replace(minute=23, second=0, microsecond=0)
    base = {
        test: (rng.uniform(3e3, 12e3), rng.uniform(4e3, 40e3), rng.randint(12, 400))
        for test in TESTS
    }
    speed = {"dxc-d3d12": 1.0, "clang-d3d12": 26, "dxc-vk": 0.9, "clang-vk": 27}
    # How fast the generated code runs on the GPU.
    gpu_speed = {"dxc-d3d12": 1.0, "clang-d3d12": 0.96, "dxc-vk": 1.04, "clang-vk": 0.99}
    size = {"dxc-d3d12": 1.0, "clang-d3d12": 1.08, "dxc-vk": 1.3, "clang-vk": 1.42}
    for n in range(count):
        directory = root / f"run-{n}"
        directory.mkdir()
        progress = n / max(1, count - 1)
        suites = {}
        for suite in SUITES:
            clang = suite.startswith("clang")
            # Clang slowly improves, and regresses once two thirds of the way in.
            drift = 1 - 0.18 * progress + (0.07 if progress > 0.66 else 0) if clang else 1
            tests, results = [], []
            for i, test in enumerate(TESTS):
                if clang and i % 11 == 4 and progress < 0.4:  # Starts passing later.
                    results.append({"name": f"OffloadTest :: {test}", "code": "XFAIL"})
                    continue
                failed = rng.random() < 0.004
                code = "FAIL" if failed else "PASS"
                results.append({"name": f"OffloadTest :: {test}", "code": code})
                compile_us, run_us, instructions = base[test]
                compile_us *= speed[suite] * drift * rng.gauss(1, 0.015)
                gpu_us = run_us * 0.6 * gpu_speed[suite] * rng.gauss(1, 0.01)
                if clang and progress > 0.5 and i % 4 == 0:
                    gpu_us *= 0.85
                copies_us = 40 + run_us * 0.02
                run_us *= rng.gauss(1, 0.05)
                instructions *= size[suite]
                if clang and progress > 0.5 and i % 4 == 0:
                    instructions *= 0.9
                share = dict(zip(COUNTERS, (1, 0.1, 0.5, 0.05, 0.15, 0.02, 0.03)))
                tests.append(
                    {
                        "name": test,
                        "traces": [
                            trace(
                                "compile",
                                {
                                    "Compile" if clang else "ExecuteCompiler": compile_us,
                                    "Frontend": compile_us * 0.45,
                                    "Backend": compile_us * 0.35,
                                },
                            ),
                            trace(
                                "runtime",
                                {
                                    "Offloader": run_us * 2,
                                    "ExecuteProgram": run_us,
                                    "CreatePipeline": run_us * 0.3,
                                },
                                {
                                    "Setup": copies_us * 0.6,
                                    "Execute": gpu_us,
                                    "Readback": copies_us * 0.4,
                                    "Total": gpu_us + copies_us,
                                },
                            ),
                        ],
                        "shader_stats": [
                            {
                                "path": "sample",
                                "output": "%t.o",
                                "stats": {
                                    "functions": [],
                                    **{c: math.ceil(instructions * s) for c, s in share.items()},
                                },
                            }
                        ],
                    }
                )
            (directory / f"{suite}.profile").write_text(json.dumps({"tests": tests}))
            (directory / f"{suite}.lit.json").write_text(json.dumps({"tests": results}))
            codes = [result["code"] for result in results]
            suites[suite] = {
                "lit": {code: codes.count(code) for code in sorted(set(codes))},
                "failed_tests": [r["name"] for r in results if r["code"] == "FAIL"],
            }
        run = {
            "machine": "sample",
            "host": f"sample-{n % 2 + 1}",
            "started": (now - timedelta(hours=24 / DAY * (count - 1 - n))).isoformat(),
            "github_run_id": str(50000000000 + n),
            "repeats": 5,
            "sources": {
                name: {"url": url, "sha": f"{rng.getrandbits(160):040x}"}
                for name, url in SOURCES.items()
            },
            "cxx_compilers": {
                name: {"name": "clang-cl", "id": "Clang", "version": "22.1.3"} for name in ("llvm", "dxc")
            },
            # DXC's source never changes here, but its build flips between two
            # binaries, like a build whose layout isn't reproducible.
            "compiler_binaries": {
                "llvm": {"clang-dxc.exe": {"sha256": f"{rng.getrandbits(256):064x}", "bytes": 98000000}},
                "dxc": {name: {"sha256": f"{(n % 3 == 0) * 7 + i:064x}", "bytes": 30000000}
                        for i, name in enumerate(("dxcompiler.dll", "dxc.exe", "dxil.dll"))},
            },
            # The second machine's driver is updated two thirds of the way in.
            "devices": DEVICES.format(
                driver="31.0.178.0" if n % 2 and progress > 0.66 else "31.0.85.0"),
            "suites": suites,
        }
        (directory / "run.json").write_text(json.dumps(run))


def sample_experiment(baseline, directory):
    """Make a run of another Clang branch that compiles 15% faster."""
    shutil.copytree(baseline, directory)
    for path in directory.glob("dxc-*"):
        path.unlink()
    for path in directory.glob("*.profile"):
        profile = json.loads(path.read_text())
        for test in profile["tests"]:
            for total in test["traces"][0]["totals"]:
                total["duration_us"] = round(total["duration_us"] * 0.85)
        path.write_text(json.dumps(profile))
    run = json.loads((directory / "run.json").read_text())
    started = datetime.fromisoformat(run["started"]) + timedelta(hours=1)
    run["started"] = started.isoformat()
    run["sources"]["llvm"]["sha"] = "e" * 40
    run["requested"] = {"LLVM_REPO": "someone/llvm-project", "LLVM_REF": "faster-sema"}
    (directory / "run.json").write_text(json.dumps(run))


class Handler(SimpleHTTPRequestHandler):
    """Serve files the way R2 does: gzipped, and readable from another origin."""

    def end_headers(self):
        self.send_header("Access-Control-Allow-Origin", "*")
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def send_head(self):
        self.gzipped = Path(self.translate_path(self.path)).is_file()
        return super().send_head()

    def send_response(self, code, message=None):
        super().send_response(code, message)
        if code == 200 and getattr(self, "gzipped", False):
            self.send_header("Content-Encoding", "gzip")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path, help="published data goes here")
    parser.add_argument("--runs", type=int, default=240)
    parser.add_argument("--serve", type=int, metavar="PORT", help="then serve it")
    args = parser.parse_args()

    data = args.directory / "data"
    shutil.rmtree(data, ignore_errors=True)
    with tempfile.TemporaryDirectory() as temporary:
        sample_runs(Path(temporary), args.runs)
        latest = Path(temporary) / f"run-{args.runs - 1}"
        sample_experiment(latest, Path(temporary) / "experiment")
        add_runs(sorted(Path(temporary).iterdir()), data)
    if args.serve:
        handler = partial(Handler, directory=str(args.directory))
        print(f"Serving sample data on port {args.serve}", flush=True)
        ThreadingHTTPServer(("", args.serve), handler).serve_forever()


if __name__ == "__main__":
    main()
