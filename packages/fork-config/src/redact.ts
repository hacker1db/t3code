export const REDACTED = "<redacted>";

/** Key names whose string values are treated as secrets in anything printed. */
export const SECRET_KEY_PATTERN =
  /(?:api[_-]?keys?|tokens?|secrets?|passwords?|passphrase|credentials?|private[_-]?key|auth|cookies?)$/i;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Environment variable names that usually hold a secret: OPENAI_API_KEY, GH_TOKEN, ... */
export const SECRET_ENV_NAME_PATTERN =
  /(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE)/i;

const ENV_VALUE_PATH = /(?:^|\.)(?:environment|env)\.\d+\.value$/;

/**
 * Whether a dot path (`providers.x.config.apiKey`) can hold a secret, by the rules redactSecrets
 * uses: any segment names a secret, or it is the `value` of an environment entry.
 */
export const isSecretPath = (path: string) =>
  ENV_VALUE_PATH.test(path) || path.split(".").some((segment) => SECRET_KEY_PATTERN.test(segment));

export const SECRET_DIAGNOSTIC_MESSAGE = "invalid value (not shown: it may be a secret)";

/**
 * Diagnostic text that is safe to send to other devices: decoder and Lua messages quote the
 * offending value, so quoted text is dropped, and a secret path gets a generic message.
 */
export function clientSafeDiagnosticMessage(path: string | undefined, message: string): string {
  if (path !== undefined && isSecretPath(path)) return SECRET_DIAGNOSTIC_MESSAGE;
  return message.replace(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`[^`]*`/g, "\u2026");
}

/**
 * Copies `value` with secrets replaced: strings under secret-looking keys, and the `value` of an
 * environment variable entry that is `sensitive` or whose `name` looks like a secret. `key` is
 * the name `value` sits under, when there is one.
 */
export function redactSecrets(value: unknown, key?: string): unknown {
  if (typeof value === "string") {
    return value.length > 0 && key !== undefined && SECRET_KEY_PATTERN.test(key) ? REDACTED : value;
  }
  if (Array.isArray(value)) return value.map((item) => redactSecrets(item, key));
  if (!isPlainObject(value)) return value;
  // Everything under a secret key is secret: `tokens = { ["github.com"] = "..." }`.
  if (key !== undefined && SECRET_KEY_PATTERN.test(key)) {
    return Object.fromEntries(
      Object.entries(value).map(([field, entry]) => [field, redactSecrets(entry, key)]),
    );
  }
  const secretEntry =
    value.sensitive === true ||
    (typeof value.name === "string" &&
      (SECRET_KEY_PATTERN.test(value.name) || SECRET_ENV_NAME_PATTERN.test(value.name)));
  return Object.fromEntries(
    Object.entries(value).map(([field, entry]) => [
      field,
      secretEntry && field === "value" && typeof entry === "string" && entry.length > 0
        ? REDACTED
        : redactSecrets(entry, field),
    ]),
  );
}
