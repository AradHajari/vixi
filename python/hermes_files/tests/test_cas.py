"""Security & compatibility tests for hermes_files.edu.cas (PY-04)."""
from __future__ import annotations

from pathlib import Path

import pytest

pytest.importorskip("sympy")

from hermes_files.edu import cas  # noqa: E402
from hermes_files.util import ToolError  # noqa: E402


def test_cas_no_star_exec():
    src = Path(cas.__file__).read_text()
    assert 'exec("from sympy import *"' not in src
    assert "exec('from sympy import *'" not in src


@pytest.mark.parametrize("evil", [
    "__import__('os')",
    "\uff3f\uff3fimport\uff3f\uff3f(1)",        # Unicode NFKC fullwidth underscore bypass
    "Matrix([[1, 2], [3, 4]]).__class__.__mro__",
    "Matrix([[1, 2], [3, 4]]).tolist()",            # non-allowlisted attribute
    "(lambda x: x)(1)",
    "[x for x in [1, 2, 3]]",                       # list comprehension
    "{x: x for x in [1, 2]}",                       # dict comprehension
    "sympify(1, locals={})",                        # sympify blocked
    "Matrix([[2**2**2**2**2, 0], [0, 1]])",         # power tower DoS in SymPy fallback
    "Matrix([[2**100000, 0], [0, 1]])",             # huge exponent DoS in SymPy fallback
    "Matrix([[factorial(10**9), 0], [0, 1]])",      # huge factorial DoS in SymPy fallback
    "Matrix([[factorial(5000), 0], [0, 1]])",       # huge factorial DoS in SymPy fallback
    "Matrix([[1, 0], [0, 1]])._mat",                # leading underscore attribute
    "2**2**2**2**2",                                # power tower DoS (client grammar)
    "2**100000",                                    # huge exponent DoS (client grammar)
])
def test_cas_blocks_unicode_bypass_attribute_access_and_huge_exponent(evil: str):
    with pytest.raises(ToolError):
        cas.run({"task": "simplify", "expr": evil})


def test_cas_type_not_in_namespace():
    ns = cas._sympy_namespace()
    assert ns["__builtins__"] == {}
    for forbidden in ("type", "eval", "exec", "open", "sympify", "__import__", "getattr", "globals", "locals"):
        assert forbidden not in ns


def test_cas_legitimate_sympy_still_works():
    assert cas.run({"task": "evaluate", "expr": "Matrix([[2, 1], [5, 3]]).det()"})["result"] == "1"
    assert cas.run({"task": "simplify", "expr": "integrate(x^2, (x, 0, 3))"})["result"] == "9"
    assert cas.run({"task": "solve", "expr": "x^2 - 5x + 6 = 0"})["result"] == "x = 2, x = 3"
    assert cas.run({"task": "check", "expr": "sin(x)^2 + cos(x)^2", "other": "1"})["result"] == "equivalent"
    assert cas.run({"task": "check", "expr": "x + 1", "other": "x + 2"})["result"] == "not equivalent"
