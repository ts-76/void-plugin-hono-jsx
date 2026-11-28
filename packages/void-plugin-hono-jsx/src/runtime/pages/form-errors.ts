import { isEqualFormValue } from 'void/pages-client';

// Follows Void 1.12's `useForm()` handling of nested error keys such as `profile.name`
// and `contacts.0.email`. Kept local so that hosts down to Void 1.6.2 keep working.

type Errors = Readonly<Record<string, string>>;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object') return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasField(value: unknown, field: string): value is Record<string, unknown> {
  return (isPlainObject(value) || Array.isArray(value)) && Object.hasOwn(value, field);
}

/** Splits a dotted error key into the keys that exist in either value, longest first. */
function valuePath(field: string, previous: unknown, next: unknown = previous): string[] {
  const path: string[] = [];
  for (;;) {
    let key = field;
    while (!hasField(previous, key) && !hasField(next, key)) {
      const dot = key.lastIndexOf('.');
      if (dot === -1) break;
      key = key.slice(0, dot);
    }
    path.push(key);
    if (key === field) return path;
    previous = hasField(previous, key) ? previous[key] : undefined;
    next = hasField(next, key) ? next[key] : undefined;
    field = field.slice(key.length + 1);
  }
}

function valueChanged(previous: unknown, next: unknown, path: string[]): boolean {
  for (const key of path) {
    if (Object.is(previous, next)) return false;
    if (!hasField(previous, key)) {
      if (hasField(next, key)) return true;
      return !(
        (isPlainObject(previous) && isPlainObject(next)) ||
        (Array.isArray(previous) && Array.isArray(next))
      );
    }
    if (!hasField(next, key)) return true;
    previous = previous[key];
    next = (next as Record<string, unknown>)[key];
  }
  return !isEqualFormValue(previous, next);
}

/** The error keys whose field values changed, including keys below a replaced parent. */
export function changedFormErrorKeys(errors: Errors, previous: unknown, next: unknown): string[] {
  return Object.keys(errors).filter((key) =>
    valueChanged(previous, next, valuePath(key, previous, next)),
  );
}

/** The error keys on explicitly cleared fields and their descendants. */
export function formErrorKeysWithin(errors: Errors, fields: readonly string[], data: unknown) {
  const parents = fields.map((field) => valuePath(field, data));
  return Object.keys(errors).filter((key) => {
    const path = valuePath(key, data);
    return parents.some((parent) => parent.every((part, index) => part === path[index]));
  });
}

/** Removes only the selected keys, keeping the same object when nothing changes. */
export function omitFormErrors(errors: Record<string, string>, keys: readonly string[]) {
  if (keys.length === 0) return errors;
  const next = { ...errors };
  for (const key of keys) delete next[key];
  return next;
}
