import os
import sys

from .cli import main

code = main()
sys.stdout.flush()
sys.stderr.flush()
# Skip interpreter teardown: native libs (ctranslate2/onnxruntime) can abort in their static destructors after the
# JSON has already been written, which would turn a success into a crash exit status.
os._exit(code)
