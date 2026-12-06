"use client";
/**
 * A password field with its eye (see what was typed) and a Caps Lock line while the key is on. One implementation for
 * sign in, sign up, the password reset and the self-hosted setup wizard. Looks: `.au-pass` / `.au-eye` in auth.css.
 */
import { useState, type InputHTMLAttributes } from "react";
import { useT } from "./i18n/provider";
import "./auth.css";

const EyeGlyph = ({ off }: { off: boolean }) => (
  <svg viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    <path d="M1.8 10S4.8 4.6 10 4.6 18.2 10 18.2 10 15.2 15.4 10 15.4 1.8 10 1.8 10z" /><circle cx="10" cy="10" r="2.4" />
    {off && <path d="M3.5 3.5l13 13" />}
  </svg>
);

export function PasswordInput({ id, value, onValue, onBlur, ...input }: { id: string; value: string; onValue: (v: string) => void } &
  Omit<InputHTMLAttributes<HTMLInputElement>, "id" | "type" | "value" | "onChange" | "className" | "onKeyDown" | "onKeyUp">) {
  const f = useT("auth.form");
  const [show, setShow] = useState(false);
  const [capsLock, setCapsLock] = useState(false);
  return (
    <>
      <div className="au-pass">
        <input
          id={id} type={show ? "text" : "password"} className="input" autoCapitalize="none" autoCorrect="off" spellCheck={false} {...input} value={value}
          onChange={(e) => onValue(e.target.value)}
          onKeyDown={(e) => setCapsLock(e.getModifierState("CapsLock"))} onKeyUp={(e) => setCapsLock(e.getModifierState("CapsLock"))}
          onBlur={(e) => { setCapsLock(false); onBlur?.(e); }}
        />
        {/* The press never takes the focus (or the phone's keyboard) away from the field. */}
        {/* Named by its hidden text, not aria-label: "Password" must keep meaning the field alone to label lookups. */}
        <button type="button" className="au-eye" aria-pressed={show} title={f(show ? "hidePassword" : "showPassword")} onMouseDown={(e) => e.preventDefault()} onClick={() => { setShow((v) => !v); document.getElementById(id)?.focus(); }}>
          <EyeGlyph off={show} /><span className="sr-only">{f(show ? "hidePassword" : "showPassword")}</span>
        </button>
      </div>
      {capsLock && <p className="field-help" role="status" data-testid="caps-lock">{f("capsLock")}</p>}
    </>
  );
}
