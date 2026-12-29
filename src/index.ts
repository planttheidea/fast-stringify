interface StabilizerItem {
  key: string;
  value: any;
}

interface StabilizerOptions {
  /**
   * Get the value for a given key.
   */
  get: (key: string) => any;
}

export type Stabilizer = (a: StabilizerItem, b: StabilizerItem, options: StabilizerOptions) => number;
export type Replacer = (key: string, value: any) => any;
export type CircularReplacer = (key: string, value: any, referenceKey: string) => any;

interface BaseOptions {
  /**
   * Custom replacer function for circular reference values.
   *
   * If not provided, circular references are replaced with `[ref=##]` where `##` is a
   * dot-separated path to the original reference (e.g. `[ref=.nested.obj]`). Keys that would be
   * ambiguous left bare, because they are empty or contain a `.`, `"`, or `\`, are quoted as JSON
   * strings (e.g. `[ref=.nested."obj.name"]`).
   */
  circularReplacer?: CircularReplacer;
  /**
   * White space used when indenting, either as a number of spaces or as the literal string to
   * indent with (e.g. `'\t'`).
   */
  indent?: number | string;
  /**
   * Custom replacer function for standard values.
   */
  replacer?: Replacer;
  /**
   * If true, stable key ordering is used.
   */
  stable?: boolean;
  /**
   * Custom stabilizer function for stable key ordering when the `stable` option is set to `true`.
   *
   * If not provided, keys are sorted in ascending order by UTF-16 code unit, which is the default
   * `Array.prototype.sort` ordering. This is deliberate: locale-aware comparison would make output
   * vary between environments, which defeats the purpose of stable ordering.
   */
  stabilizer?: Stabilizer;
}

interface SimpleOptions extends BaseOptions {
  stable?: never;
  stabilizer?: never;
}

interface UnstableOptions extends BaseOptions {
  stable: false;
  stabilizer?: never;
}

interface StableOptions extends BaseOptions {
  stable: true;
  stabilizer?: Stabilizer;
}

export type Options = SimpleOptions | StableOptions | UnstableOptions;

/**
 * Consistent reference for no options passed, to avoid garbage.
 */
const DEFAULT_OPTIONS: Options = {};

/**
 * Stringifier that handles circular values.
 */
export function stringify(value: undefined | symbol | ((...args: any[]) => any), options?: Options): undefined;
// eslint-disable-next-line @typescript-eslint/no-unnecessary-type-parameters
export function stringify<Value>(value: Value, options?: Options): string;
export function stringify(
  value: unknown,
  { indent, replacer, circularReplacer, stable, stabilizer }: Options = DEFAULT_OPTIONS,
): string | undefined {
  // The chain of ancestors as `JSON.stringify` sees them, matched against `this`.
  const holders: any[] = [];
  // The chain of ancestors as the caller passed them, matched against incoming values. These
  // diverge from `holders` whenever the object handed back to `JSON.stringify` is not the one
  // received, which happens when `stable` sorts into a copy or a `replacer` swaps the value. When
  // neither can happen the two chains are always identical, so they are aliased to avoid the
  // bookkeeping entirely.
  const tracksSources = !!stable || !!replacer;
  const sources: any[] = tracksSources ? [] : holders;
  // The key each entry in `holders` was reached under, so that a circular value can be reported
  // as the path leading to it. Only written when an ancestor is added, since that is the only
  // time it is ever read back.
  const keys: string[] = [];

  const sortComparator = stable && stabilizer ? getSortComparator(stabilizer) : undefined;

  let pendingHolder: any;
  let pendingSource: any;
  // The key of the value most recently descended into. `JSON.stringify` walks depth first, so the
  // next object handed back is always a property of that value, which makes this the key the
  // ancestor about to be added was reached under.
  let pendingKey = '';
  let isRoot = true;

  return JSON.stringify(
    value,
    function replace(this: any, key: string, rawValue: any) {
      let value = rawValue;

      // The first replacer call is the root even when a primitive is replaced with an object.
      if (isRoot) {
        isRoot = false;

        if (tracksSources) {
          sources[0] = value;
        }

        keys[0] = key;

        if (stable && typeof value === 'object' && value !== null && !Array.isArray(value)) {
          value = sortKeys(value as object, sortComparator?.(value));
        }

        // The root's entry must be what JSON.stringify actually descends into, including replacements.
        const rootValue = replacer ? replacer.call(this, key, value) : value;

        holders[0] = rootValue;

        return rootValue;
      }

      if (replacer || (typeof value === 'object' && value !== null)) {
        const thisCutoff = holders.indexOf(this) + 1;

        if (thisCutoff === 0) {
          const length = holders.length;

          holders[length] = this;
          keys[length] = pendingKey;

          if (tracksSources) {
            sources[length] = this === pendingHolder ? pendingSource : this;
          }
        } else if (thisCutoff !== holders.length) {
          holders.length = thisCutoff;

          if (tracksSources) {
            sources.length = thisCutoff;
          }
        }
      }

      if (typeof value === 'object' && value !== null) {
        const valueCutoff = getReferenceCutoff(value, sources, replacer ? holders : sources);

        if (valueCutoff > 0) {
          const referenceKey = getReferenceKey(keys, valueCutoff);

          return circularReplacer
            ? circularReplacer.call(this, key, value, referenceKey)
            : '[ref=' + referenceKey + ']';
        }

        if (stable && !Array.isArray(value)) {
          value = sortKeys(value as object, sortComparator?.(value));
        }
      }

      const replacedValue = replacer ? replacer.call(this, key, value) : value;

      if (typeof replacedValue === 'object' && replacedValue !== null) {
        if (replacer && replacedValue !== value) {
          const valueCutoff = getReferenceCutoff(replacedValue, sources, holders);

          if (valueCutoff > 0) {
            const referenceKey = getReferenceKey(keys, valueCutoff);

            return circularReplacer
              ? circularReplacer.call(this, key, replacedValue, referenceKey)
              : '[ref=' + referenceKey + ']';
          }
        }

        pendingKey = key;
        pendingHolder = replacedValue;
        pendingSource = rawValue;
      }

      return replacedValue;
    },
    indent,
  );
}

/** Find the earliest original or replacement ancestor, whose path identifies a circular value. */
function getReferenceCutoff(value: any, sources: any[], holders: any[]) {
  let cutoff = sources.indexOf(value) + 1;

  if (holders !== sources) {
    const holderCutoff = holders.indexOf(value) + 1;

    if (holderCutoff > 0 && (cutoff === 0 || holderCutoff < cutoff)) {
      cutoff = holderCutoff;
    }
  }

  return cutoff;
}

/**
 * Keys that would be ambiguous left bare in a dot-separated path: an empty key, or one containing
 * the separator itself or the quoting characters.
 */
const AMBIGUOUS_KEY = /^$|[."\\]/;

/**
 * Build the dot-separated path leading to the value at `cutoff` in the chain of ancestors. Keys
 * that cannot be left bare are quoted as JSON strings, which both delimits them and escapes any
 * quotes or backslashes they contain, so the path always identifies exactly one value.
 */
function getReferenceKey(keys: string[], cutoff: number) {
  let referenceKey = '';

  // `keys[0]` is the root's own key, which is always empty and is what produces the leading
  // separator, so it is never quoted.
  for (let index = 1; index < cutoff; index++) {
    const key = keys[index]!;

    referenceKey += '.' + (AMBIGUOUS_KEY.test(key) ? JSON.stringify(key) : key);
  }

  return referenceKey || '.';
}

function sortKeys(value: object, comparator: ((a: string, b: string) => number) | undefined) {
  const sortedKeys = Object.keys(value).sort(comparator);
  const sorted: Record<string, any> = {};

  for (let index = 0; index < sortedKeys.length; index++) {
    const sortedKey = sortedKeys[index]!;

    if (sortedKey === '__proto__') {
      Object.defineProperty(sorted, sortedKey, {
        configurable: true,
        enumerable: true,
        value: (value as Record<string, any>)[sortedKey],
        writable: true,
      });
    } else {
      sorted[sortedKey] = (value as Record<string, any>)[sortedKey];
    }
  }

  return sorted;
}

function getSortComparator(stabilizer: Stabilizer) {
  return (target: any) => {
    const options = { get: (key: string) => target[key] };

    return (a: string, b: string) => stabilizer({ key: a, value: target[a] }, { key: b, value: target[b] }, options);
  };
}
