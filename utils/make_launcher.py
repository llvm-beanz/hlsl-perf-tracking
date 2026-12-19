#!/usr/bin/env python3
"""Make an executable that runs a Python script with this Python interpreter.

The offloader starts its shader analyzer directly, and Windows can't start a .py
file that way. This creates the same kind of .exe launcher that pip installs for
command-line tools. It requires the distlib package.
"""

import argparse
import tempfile
from pathlib import Path

from distlib.scripts import ScriptMaker


def make_launcher(script, directory):
    directory.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory() as temporary:
        # Run the script in place, because it looks for files next to itself.
        stub = Path(temporary) / script.name
        stub.write_text(
            "#!python\n"
            "import runpy\n"
            f"runpy.run_path({str(script)!r}, run_name='__main__')\n",
            encoding="utf-8",
        )
        maker = ScriptMaker(temporary, str(directory))
        maker.force = True
        maker.set_mode = True
        (launcher,) = maker.make(script.name)
    return Path(launcher)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("script", type=Path)
    parser.add_argument("directory", type=Path, help="where to put the launcher")
    args = parser.parse_args()
    if not args.script.is_file():
        parser.error(f"script does not exist: {args.script}")
    print(make_launcher(args.script.resolve(), args.directory.resolve()))


if __name__ == "__main__":
    main()
