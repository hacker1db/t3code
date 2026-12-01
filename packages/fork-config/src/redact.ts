export const REDACTED = "<redacted>";

/** Key names whose string values are treated as secrets in anything printed. */
export const SECRET_KEY_PATTERN =
  /(?:api[_-]?keys?|tokens?|secrets?|passwords?|passphrase|credentials?|private[_-]?key|auth|cookies?)$/i;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Environment variable names that usually hold a secret: OPENAI_API_KEY, GH_TOKEN, ... */
export const SECRET_ENV_NAME_PATTERN =
  /(?:TOKEN|KEY|SECRET|PASSWORD|PASSWD|AUTH|CREDENTIAL|COOKIE|PRIVATE)/i;

/** Whether the last segment of a dot path (`providers.x.config.apiKey`) names a secret. */
export const isSecretPath = (path: string) =>
  SECRET_KEY_PATTERN.test(path.split(".").at(-1) ?? path);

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
