/** Credential patterns shared by the Bash commit guard and the team-store screen. Match line by line. */
export const PEM = /-----BEGIN [A-Z ]*PRIVATE KEY-----/;
export const KEY_ASSIGNMENT = /\b(api[_-]?key|secret|token|password|passwd|pwd|private[_-]?key|access[_-]?key)\b[^\n]{0,40}[=:]\s*['"`]?([A-Za-z0-9_\-/+=.]{20,})/i;
/** Only a finding when KEY_WORDS is on the same line. */
export const LONG_TOKEN = /\b(?:[A-Fa-f0-9]{40,}|[A-Za-z0-9+/]{40,}={0,2})\b/;
export const KEY_WORDS = /\b(key|secret|token|password|passwd|credential)\b/i;
