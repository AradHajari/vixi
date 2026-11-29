// One concern, on purpose: React's rules of hooks. A broken hook order blanks the whole app (React #310, BUG-DEVB-1,
// QA-001), and it is cheap to catch statically. Not a style linter: add other rules only with a reason as strong as this.
//
// What each rule catches (fixtures: apps/desktop/src/hooks-lint.test.ts):
// - rules-of-hooks: a hook after an early return, in a condition or loop, in a callback, in a non-component function.
// - hooks (React Compiler): `api.useQuery()` / member hooks after a return, hooks in a component created during render.
// - static-components: a component defined inside another component's render (a new type every render, state lost).
// - component-hook-factories: components or hooks made by a factory called during render.
// - capitalized-calls: a component called as a plain function (`{on ? Row() : null}`): its hooks join the caller's, so
//   the caller's hook count changes with `on`. Not in apps/mobile, where `Gesture.Pan()` (gesture handler) is a false
//   positive.
// - no-restricted-syntax (selectors, everywhere, mobile included): a hook aliased to a name without `use`
//   (`const grab = useRef`); a bare `Row()` call in what a component renders or returns; a hook called on a lowercase
//   object (`api.useQuery()`, invisible to rules-of-hooks, which only knows `React.useX` / `Namespace.useX`); a component
//   defined inside another component. The React Compiler rules above report NOTHING, and say nothing, for a component
//   the compiler gives up on (a `try { } finally { }` anywhere in it, even in an async click handler, is enough), so
//   these selectors are the compiler-independent fallback for those shapes.
import reactHooks from "eslint-plugin-react-hooks";
import tsParser from "@typescript-eslint/parser";

const HOOK_ALIAS = {
  selector: "VariableDeclarator[id.type='Identifier'][id.name!=/^use/][init.type='Identifier'][init.name=/^use[A-Z]/]",
  message: "A hook stored under a name without `use` hides it from the rules of hooks. Call it directly, or name it useSomething.",
};
const COMPONENT_CALL = {
  // Calls in what a component renders or returns (helpers like MathJax's RegisterHTMLHandler(...) elsewhere are fine).
  selector: ":matches(JSXExpressionContainer, ReturnStatement) CallExpression[callee.type='Identifier'][callee.name=/^[A-Z]/]:not([callee.name=/^(Number|String|Boolean|Symbol|BigInt|Array|Object|Date|Error|TypeError|RangeError|Promise|Set|Map|WeakMap|WeakSet|URL|URLSearchParams|RegExp|JSON|Math|Intl|Proxy|Reflect|Uint8Array|ArrayBuffer|DataView|Blob|File|FormData|Headers|Request|Response|AbortController|TextEncoder|TextDecoder)$/])",
  message: "Do not call a component as a function: render it as <Component />, or its hooks become the caller's (React #310).",
};

// What a component is to the selectors below: a PascalCase function declaration, or an arrow/function expression assigned
// to a PascalCase name.
const COMPONENT = ":matches(FunctionDeclaration[id.name=/^[A-Z]/], VariableDeclarator[id.name=/^[A-Z]/] > :matches(ArrowFunctionExpression, FunctionExpression))";
const COMPONENT_CALL_IN_COMPONENT = {
  // The compiler-independent fallback for capitalized-calls outside apps/mobile: `Row()` / `Row(props)` (PascalCase, at
  // most one argument) in what a component renders or returns. SCREAMING_CASE helpers (`ORG_ID()`) and multi-argument
  // helpers (`AppNameOf(a, t)`) are not components and are left alone.
  selector: `${COMPONENT} :matches(JSXExpressionContainer, ReturnStatement) CallExpression[callee.type='Identifier'][callee.name=/^[A-Z][a-z]/]:matches([arguments.length=0], [arguments.length=1]):not([callee.name=/^(Number|String|Boolean|Symbol|BigInt|Array|Object|Date|Error|TypeError|RangeError|Promise|Set|Map|WeakMap|WeakSet|Proxy|Reflect|Blob|File|FormData|Headers|Request|Response)$/])`,
  message: COMPONENT_CALL.message,
};
const MEMBER_HOOK = {
  // rules-of-hooks checks `useX()` and `Namespace.useX()` (PascalCase object) only; `api.useQuery()` in a component or a
  // custom hook slips past it (and past the compiler when it bails). `vi.useFakeTimers()` in a test is not in either.
  selector: `:matches(${COMPONENT}, FunctionDeclaration[id.name=/^use[A-Z]/], VariableDeclarator[id.name=/^use[A-Z]/] > :matches(ArrowFunctionExpression, FunctionExpression)) CallExpression[callee.type='MemberExpression'][callee.computed=false][callee.property.name=/^use[A-Z]/]:not([callee.object.type='Identifier'][callee.object.name=/^[A-Z]/])`,
  message: "rules-of-hooks cannot see a hook called on a lowercase object. Import the hook and call it as useSomething(), or call it on a PascalCase namespace.",
};
const NESTED_COMPONENT = {
  // A component created during another component's render: a new type every render (state lost, effects re-run).
  selector: `${COMPONENT} :matches(FunctionDeclaration[id.name=/^[A-Z]/], VariableDeclarator[id.name=/^[A-Z]/][init.type=/^(ArrowFunctionExpression|FunctionExpression)$/])`,
  message: "Do not define a component inside another component: move it to module level (a new component type every render loses its state).",
};
// The React Compiler rules report nothing, silently, for a component the compiler gives up on (a `try { } finally { }`
// anywhere in it is enough), so these selectors run everywhere as the compiler-independent fallback.
const SELECTORS = ["error", HOOK_ALIAS, COMPONENT_CALL_IN_COMPONENT, MEMBER_HOOK, NESTED_COMPONENT];
// apps/mobile has no capitalized-calls (Gesture.Pan()), so it keeps the broader component-call selector.
const MOBILE_SELECTORS = ["error", HOOK_ALIAS, COMPONENT_CALL, MEMBER_HOOK, NESTED_COMPONENT];

const SOURCES = ["apps/*/{src,app,components,lib}/**/*.{ts,tsx,js,jsx,mjs,cjs}", "packages/*/src/**/*.{ts,tsx,js,jsx,mjs,cjs}"];
const MOBILE = ["apps/mobile/{src,app,components,lib}/**/*.{ts,tsx,js,jsx,mjs,cjs}"];

export default [
  {
    ignores: [
      "**/node_modules/**", "**/dist/**", "**/build/**", "**/.next/**", "**/.next-*/**", "**/.expo/**", "**/www/**",
      "**/ios/**", "**/android/**", "**/src-tauri/**", "**/e2e/**", "**/test-results/**", "**/coverage/**",
      "services/**", "python/**", "evals/**", "evidence/**", "docs/**", "images/**", "infra/**", "modules/**", "scripts/**",
      "apps/*/scripts/**",
    ],
  },
  {
    files: SOURCES,
    languageOptions: { parser: tsParser, parserOptions: { ecmaFeatures: { jsx: true } } },
    plugins: { "react-hooks": reactHooks },
    rules: {
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/hooks": "error",
      "react-hooks/static-components": "error",
      "react-hooks/component-hook-factories": "error",
      "react-hooks/capitalized-calls": "error",
      "no-restricted-syntax": SELECTORS,
    },
    // The tree still carries eslint-disable comments for rules this config does not load (next, jsx-a11y,
    // typescript-eslint, exhaustive-deps). Ignore all inline config: those comments stay harmless, and nobody can
    // silence a hooks rule with a comment.
    linterOptions: { noInlineConfig: true, reportUnusedDisableDirectives: "off" },
  },
  {
    files: MOBILE,
    rules: {
      "react-hooks/capitalized-calls": "off",
      "no-restricted-syntax": MOBILE_SELECTORS,
    },
  },
];
