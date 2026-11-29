"""Sample study objects used by the edu tests and for the evidence PDFs (realistic content, real math)."""

QUIZ = {
    "kind": "quiz", "title": "Derivatives and integrals", "subtitle": "Calculus I · Unit 4 review",
    "meta": {"class": "AP Calculus AB", "time_limit_min": 30},
    "instructions_md": "Show your work for every math question. Calculators are **not** allowed.",
    "questions": [
        {"id": "q1", "kind": "mcq", "points": 1, "topic": "power rule",
         "prompt_md": "What is $\\frac{d}{dx}\\left(3x^4 - 2x\\right)$?",
         "choices": [{"id": "a", "md": "$12x^3 - 2$"}, {"id": "b", "md": "$12x^3$"}, {"id": "c", "md": "$3x^3 - 2$"},
                     {"id": "d", "md": "$\\frac{3}{5}x^5 - x^2$"}],
         "answer": "a", "explanation_md": "Power rule term by term: $4\\cdot 3x^3 - 2$."},
        {"id": "q2", "kind": "numeric", "points": 2, "topic": "definite integrals",
         "prompt_md": "Evaluate $$\\int_0^3 x^2\\,dx$$", "answer": 9, "tolerance": 0.01,
         "explanation_md": "$\\left[\\frac{x^3}{3}\\right]_0^3 = 9$.", "source": {"sourceId": "s1", "page": 212}},
        {"id": "q3", "kind": "math", "points": 2, "topic": "chain rule",
         "prompt_md": "Differentiate $f(x) = \\sin\\left(x^2\\right)$.", "answer": "2x cos(x^2)",
         "explanation_md": "Chain rule: $f'(x) = \\cos(x^2)\\cdot 2x$."},
        {"id": "q4", "kind": "truefalse", "points": 1, "prompt_md": "$\\displaystyle\\lim_{x\\to 0}\\frac{\\sin x}{x} = 1$",
         "answer": True},
        {"id": "q5", "kind": "multi", "points": 2, "prompt_md": "Which functions are continuous on $\\mathbb{R}$?",
         "choices": [{"id": "a", "md": "$e^x$"}, {"id": "b", "md": "$\\frac{1}{x}$"}, {"id": "c", "md": "$|x|$"},
                     {"id": "d", "md": "$\\tan x$"}], "answer": ["a", "c"]},
        {"id": "q6", "kind": "fill", "points": 1, "prompt_md": "The derivative of $\\ln x$ is ______.", "answer": "1/x",
         "accept": ["x^-1"]},
        {"id": "q7", "kind": "short", "points": 4, "topic": "FTC",
         "prompt_md": "Explain why $\\frac{d}{dx}\\int_a^x f(t)\\,dt = f(x)$ when $f$ is continuous.",
         "expected_md": "By the Fundamental Theorem of Calculus (part 1), $F(x)=\\int_a^x f(t)\\,dt$ is an antiderivative of $f$."},
        {"id": "q8", "kind": "numeric", "points": 2, "prompt_md": "Compute $\\det\\begin{pmatrix} 2 & 1 \\\\ 5 & 3 \\end{pmatrix}$.",
         "answer": 1},
        {"id": "q9", "kind": "order", "points": 1, "prompt_md": "Order from smallest to largest.",
         "choices": [{"id": "a", "md": "$\\sqrt{2}$"}, {"id": "b", "md": "$\\frac{\\pi}{2}$"}, {"id": "c", "md": "$\\frac{1}{2}$"}],
         "answer": ["c", "a", "b"]},
    ],
}

DECK = {
    "kind": "deck", "title": "Photosynthesis", "subtitle": "Biology · Chapter 8",
    "cards": [
        {"kind": "basic", "front_md": "Where do the light-dependent reactions happen?", "back_md": "In the **thylakoid membranes** of the chloroplast."},
        {"kind": "basic", "front_md": "Overall equation of photosynthesis",
         "back_md": "$$6\\,\\mathrm{CO_2} + 6\\,\\mathrm{H_2O} \\xrightarrow{\\text{light}} \\mathrm{C_6H_{12}O_6} + 6\\,\\mathrm{O_2}$$"},
        {"kind": "cloze", "front_md": "The Calvin cycle fixes carbon using the enzyme {{c1::RuBisCO}}.", "back_md": ""},
        {"kind": "mcq", "front_md": "Which pigment absorbs mostly blue and red light?",
         "choices": [{"id": "a", "md": "Chlorophyll a"}, {"id": "b", "md": "Carotene"}], "back_md": "A. Chlorophyll a"},
        {"kind": "basic", "front_md": "What does ATP synthase use to make ATP?", "back_md": "The proton gradient across the thylakoid membrane (chemiosmosis)."},
        {"kind": "basic", "front_md": "Products of the light reactions", "back_md": "ATP, NADPH and $\\mathrm{O_2}$"},
        {"kind": "basic", "front_md": "Where is the Calvin cycle?", "back_md": "The stroma"},
        {"kind": "basic", "front_md": "Photon energy", "back_md": "$E = h\\nu = \\frac{hc}{\\lambda}$"},
        {"kind": "basic", "front_md": "C4 plants first fix CO₂ into…", "back_md": "a 4-carbon compound (oxaloacetate)"},
        {"kind": "basic", "front_md": "Photosystem II splits…", "back_md": "water: $2\\mathrm{H_2O} \\to 4\\mathrm{H^+} + 4e^- + \\mathrm{O_2}$"},
    ],
}

NOTES_MD = r"""## 1. Limits

A limit describes what $f(x)$ approaches as $x \to a$:

$$\lim_{x \to a} f(x) = L \iff \forall \varepsilon > 0\ \exists \delta > 0 : 0 < |x - a| < \delta \Rightarrow |f(x) - L| < \varepsilon$$

- Squeeze theorem: if $g \le f \le h$ near $a$ and $\lim g = \lim h = L$, then $\lim f = L$.
- Classic: $\displaystyle\lim_{x\to0}\frac{\sin x}{x} = 1$.

## 2. Derivative rules

| Rule | Formula |
|---|---|
| Power | $\frac{d}{dx}x^n = n x^{n-1}$ |
| Product | $(uv)' = u'v + uv'$ |
| Quotient | $\left(\frac{u}{v}\right)' = \frac{u'v - uv'}{v^2}$ |
| Chain | $\frac{d}{dx} f(g(x)) = f'(g(x))\,g'(x)$ |

## 3. Linear algebra corner

A rotation by $\theta$ is
$$R_\theta = \begin{pmatrix} \cos\theta & -\sin\theta \\ \sin\theta & \cos\theta \end{pmatrix}, \qquad \det R_\theta = 1.$$

Piecewise: $|x| = \begin{cases} x & x \ge 0 \\ -x & x < 0 \end{cases}$

Sums: $\sum_{n=1}^{\infty} \frac{1}{n^2} = \frac{\pi^2}{6}$ and the Gaussian $\int_{-\infty}^{\infty} e^{-x^2}\,dx = \sqrt{\pi}$.

Chemistry: $\ce{2H2 + O2 -> 2H2O}$, \ce{Na+ + Cl- -> NaCl(s)} and $\Delta H = \pu{-286 kJ/mol}$.

An unsupported macro falls back to its source: $\foobar{x}$.

```graph
{"version":1,"title":"y = sin(x) and its derivative","x":[-6.3,6.3],"y":[-1.5,1.5],"items":[{"kind":"fn","expr":"sin(x)","label":"sin x"},{"kind":"fn","expr":"cos(x)","label":"cos x","dashed":true}]}
```

Costs $5 and $10 stay as text. Study link: [Derivatives quiz](tavix-quiz:00000000-0000-4000-8000-000000000001).
"""

WORKSHEET = {
    "kind": "worksheet", "title": "Solving quadratics", "subtitle": "Algebra 1 · Period 3",
    "instructions_md": "Solve each equation. Show every step.",
    "markdown": "Use the quadratic formula $x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}$ when factoring is hard.",
    "questions": [
        {"id": "1", "kind": "math", "points": 2, "prompt_md": "$x^2 - 5x + 6 = 0$", "answer": "x = 2, x = 3"},
        {"id": "2", "kind": "math", "points": 2, "prompt_md": "$2x^2 + 3x - 2 = 0$", "answer": "x = 1/2, x = -2"},
        {"id": "3", "kind": "short", "points": 4, "prompt_md": "When does $ax^2+bx+c=0$ have exactly one real root? Explain using the discriminant.",
         "expected_md": "When $b^2 - 4ac = 0$."},
    ],
}

LESSON_MD = r"""## Objectives
Students will be able to apply the chain rule to composite functions such as $\sin(x^2)$ and $e^{3x+1}$.

## Warm-up (5 min)
Differentiate $f(x) = (2x+1)^3$ by expanding, then compare with $3(2x+1)^2\cdot 2$.

## Direct instruction (15 min)
$$\frac{d}{dx}f(g(x)) = f'(g(x))\cdot g'(x)$$

## Exit ticket
1. $\frac{d}{dx}\cos(5x)$
2. $\frac{d}{dx}\sqrt{1+x^2}$
"""

CHAT = [
    {"role": "user", "content": "Can you explain the chain rule with an example?", "at": "2026-10-17 18:02"},
    {"role": "assistant", "content": "Sure! If $y = \\sin(x^2)$, let $u = x^2$. Then\n\n$$\\frac{dy}{dx} = \\frac{dy}{du}\\cdot\\frac{du}{dx} = \\cos(u)\\cdot 2x = 2x\\cos(x^2).$$\n\nTry one: what is $\\frac{d}{dx}e^{3x}$?", "at": "2026-10-17 18:02"},
    {"role": "user", "content": "3e^{3x}?", "at": "2026-10-17 18:03"},
    {"role": "assistant", "content": "Exactly: $\\frac{d}{dx}e^{3x} = 3e^{3x}$. 🎉", "at": "2026-10-17 18:03"},
]

GRAPH = {"version": 1, "title": "y = a·sin(bx)", "x": [-6.3, 6.3], "y": [-3, 3],
         "items": [{"kind": "fn", "expr": "a sin(b x)", "label": "a sin(bx)"},
                   {"kind": "ineq", "expr": "x^2/4 - 2", "op": "<", "color": "green"},
                   {"kind": "point", "x": "pi/2", "y": "a", "label": "peak"},
                   {"kind": "vector", "from": [0, 0], "to": [2, 1], "label": "v"},
                   {"kind": "polar", "r": "1 + 0.3cos(3theta)", "color": "purple"},
                   {"kind": "vline", "x": -3, "label": "x = -3"}],
         "sliders": [{"name": "a", "min": 0, "max": 3, "value": 2}, {"name": "b", "min": 0.5, "max": 3, "value": 1}]}
