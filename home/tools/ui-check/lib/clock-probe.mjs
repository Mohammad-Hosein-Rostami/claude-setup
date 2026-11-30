// Purpose: the clock probe of `run --reuse`. A page function that lib/inputs.mjs adds to every batch context as an init script: in each
// frame it reports the first read of each clock or random source as a console.debug line that starts with CLOCK_MARKER. A page that reads
// one can paint other pixels from the same bytes, so its state renders: always after a clock read, and after random reads only (RANDOM_READS)
// until `run --random-proof` rendered it identically twice.
// Exports: CLOCK_MARKER, RANDOM_READS, clockProbe, clockReadOf.
// Invariants: Playwright serialises clockProbe (addInitScript(fn, arg)), so it uses nothing but its own body and `marker`. It changes no value
// the page reads: every watched function is a Proxy that forwards through Reflect (only a watched function's source text loses its name,
// V8's text for a proxy), and Date stays the constructor of its dates. It never throws into the page: an install that throws reports
// `probe not installed`, which counts as a read. Not watched: performance.now and animation-frame or event timestamps (page-relative clocks
// with no date; the self-test catches a render they drive) and reads inside a worker (a worker makes the state render by itself).

/** The start of every console line the probe sends; any other console line is the page's own. */
export const CLOCK_MARKER = 'ui-check clock read: ';

/**
 * The random sources, by the names watchMethod reports for them in clockProbe. Why: their reads may be ignored once `run --random-proof`
 * proved the state renders identically twice (lib/random-proof.mjs); every other name, `probe not installed` included, is a clock read.
 */
export const RANDOM_READS = Object.freeze(['Math.random', 'crypto.getRandomValues', 'crypto.randomUUID']);

/**
 * Watch every clock and random source of a frame and report the first read of each as one console.debug line, `marker + <api name>`.
 * Why: a page that reads the clock or random values can paint other pixels on another load of the same bytes, so its earlier render is
 * no proof of this one (for random reads only, until `run --random-proof` rendered it identically twice). Runs in every frame before the
 * page's own scripts, as `context.addInitScript(clockProbe, CLOCK_MARKER)`.
 * @param {string} marker CLOCK_MARKER, passed in because the function is serialised without its module
 * @returns {void}
 * Errors: none reach the page; an install that throws reports `marker + 'probe not installed'`, which counts as a read.
 */
export function clockProbe(marker) {
  const report = console.debug.bind(console); // first: a page that replaces console later cannot hide a read
  const { apply, construct } = Reflect; // taken before the page runs: a page that replaces Reflect later changes no watched call
  const reported = Object.create(null); // api name -> true, with no prototype a page could change
  const mark = (api) => {
    if (reported[api]) return;
    reported[api] = true;
    report(marker + api);
  };
  /** A proxy of `fn` that marks `api` when `isRead(args)` holds and returns what `fn` returns. */
  const watched = (fn, api, isRead = () => true) => new Proxy(fn, {
    apply(target, thisArg, args) {
      if (isRead(args)) mark(api);
      return apply(target, thisArg, args);
    },
  });
  /** Replace a method by its watched proxy; an absent one (crypto.randomUUID outside a secure context) is left alone. */
  const watchMethod = (owner, name, api, isRead) => {
    if (typeof owner[name] === 'function') owner[name] = watched(owner[name], api, isRead);
  };
  /** Replace an accessor's getter by `wrap(getter)`, its other attributes kept. */
  const watchGetter = (owner, name, wrap) => {
    const descriptor = Object.getOwnPropertyDescriptor(owner, name);
    Object.defineProperty(owner, name, { ...descriptor, get: wrap(descriptor.get) });
  };
  /** Date called as a function, constructed with no arguments, and Date.now; every date keeps the global Date as its constructor. */
  const watchDate = () => {
    const RealDate = Date;
    const ProxiedDate = new Proxy(RealDate, {
      apply(target, thisArg, args) {
        mark('Date()');
        return apply(target, thisArg, args);
      },
      construct(target, args, newTarget) {
        if (args.length === 0) mark('new Date()');
        return construct(target, args, newTarget);
      },
    });
    watchMethod(RealDate, 'now', 'Date.now');
    globalThis.Date = ProxiedDate;
    RealDate.prototype.constructor = ProxiedDate; // an assignment keeps its attributes (writable, configurable, not enumerable)
  };
  /** Intl.DateTimeFormat's format and formatToParts called with no date, which format the current time. */
  const watchIntl = () => {
    const api = 'Intl format with no date';
    const hasNoDate = (args) => args[0] === undefined;
    const prototype = Intl.DateTimeFormat.prototype;
    watchMethod(prototype, 'formatToParts', api, hasNoDate);
    const proxies = new WeakMap(); // one proxy per bound format function, so dtf.format === dtf.format still holds
    watchGetter(prototype, 'format', (get) => new Proxy(get, {
      apply(target, thisArg, args) {
        const format = apply(target, thisArg, args);
        if (!proxies.has(format)) proxies.set(format, watched(format, api, hasNoDate));
        return proxies.get(format);
      },
    }));
  };
  try {
    watchDate();
    watchMethod(Math, 'random', 'Math.random');
    watchMethod(Crypto.prototype, 'getRandomValues', 'crypto.getRandomValues');
    watchMethod(Crypto.prototype, 'randomUUID', 'crypto.randomUUID');
    watchGetter(Performance.prototype, 'timeOrigin', (get) => watched(get, 'performance.timeOrigin'));
    watchIntl();
    const now = globalThis.Temporal?.Now;
    for (const name of now ? Object.getOwnPropertyNames(now) : []) watchMethod(now, name, `Temporal.Now.${name}`);
  } catch {
    mark('probe not installed'); // the page never sees the error; the state renders
  }
}

/**
 * The API a console line of the probe names.
 * @param {string} text a console message's text (Playwright ConsoleMessage.text())
 * @returns {string|null} the API name, or null when the text does not start with CLOCK_MARKER (a line of the page's own)
 */
export function clockReadOf(text) {
  return text.startsWith(CLOCK_MARKER) ? text.slice(CLOCK_MARKER.length) : null;
}
