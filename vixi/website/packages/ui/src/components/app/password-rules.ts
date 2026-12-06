/** What a new password must have (the server only insists on the length; the mix keeps it from being guessable). */
export type PasswordRules = { length: boolean; mix: boolean };

export const MIN_PASSWORD = 8;

export function passwordRules(pw: string): PasswordRules {
  return { length: pw.length >= MIN_PASSWORD, mix: /\p{L}/u.test(pw) && /[\p{N}\p{P}\p{S}]/u.test(pw) };
}

export const passwordValid = (pw: string): boolean => { const r = passwordRules(pw); return r.length && r.mix; };
