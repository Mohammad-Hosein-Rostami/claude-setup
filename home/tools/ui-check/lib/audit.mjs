// Purpose: in-page responsive audit (serialised into the browser by Playwright).
// Exports: auditInPage; collectImages (the shown raster images behind `low-res-image`, natural size read by loading each URL). auditInPage also gathers plain facts (visible inputs, text nodes, text blocks, small inline interactive elements) that lib/bidi.mjs,
// lib/rendered-checks.mjs and lib/translation-hints.mjs turn into findings. Empty text-like fields (the PROBE_TYPES allow-list; every other type is
// never touched) are probed at the very end: a value is set, the computed direction read, the field put back with the native setter (no input/change
// event, no framework setter, selection stays 0,0, and the `selectionchange` the browser queues is swallowed for a moment). Invariant: both functions must stay
// self-contained - no imports or closure variables, which is why each is one function (C3 exception: Playwright serialises it whole).

/**
 * Runs inside the page. Returns layout-invariant violations for the current viewport.
 * @param {{minTarget: number, minText: number, smallViewport: number, max: number}} cfg
 * @returns {{scrollWidth: number, clientWidth: number, findings: {check: string, element: string, detail: string}[],
 *   fields: {element: string, type: string, inputmode: string, autocomplete: string, name: string, id: string, ariaLabel: string, direction: string|null, probed: boolean,
 *   contextDirection: string, visible: boolean, placeholder: string, placeholderDirection: string, placeholderAlign: string}[] (direction = while the field holds a value:
 *   its own value or the probe value; null when the field is not text-like or no value could be probed; contextDirection = computed direction of the element that contains the field),
 *   texts: {element: string, text: string, visible: boolean, inCode: boolean, direction: string, isolated: boolean, keepLatin: boolean}[],
 *   attributeTexts: {element: string, text: string, visible: boolean, direction: string, keepLatin: boolean}[] (placeholder shown, aria-label, title, alt, value of a submit/button input; direction = of the containing element), blocks: {element: string, tag: string, text: string, textAlign: string, direction: string, visible: boolean, dirAuto: boolean}[],
 *   inlineTargets: {element: string, width: number, height: number, siblingText: boolean}[]}}
 */
export function auditInPage(cfg) {
  const MAX_TEXT_LENGTH = 200; // a raw key is short; longer text cannot match, so it is cut to keep the facts small
  const MAX_TEXTS_PER_ELEMENT = 20;
  const PROBE_VALUE = '1'; // any non-empty value: a field's filled state only depends on the value not being empty
  const PROBE_TYPES = new Set(['text', 'search', 'tel', 'url', 'email', 'password', 'number', 'textarea']); // text-like `el.type` values only (allow-list): a date field drops '1', a file field throws
  const SELECTION_GUARD_MS = 100; // the browser queues one `selectionchange` per probed field; they arrive within a few ms, 20 ms caught all five in the measured case
  const ISOLATING_BIDI = /^(isolate|plaintext|embed)/;
  const KEEP_LATIN = '[dir=ltr],code,pre,kbd,samp,bdi'; // text in these stays as written in every language
  const BUTTON_INPUTS = new Set(['submit', 'button', 'reset']); // their `value` attribute is the button's label
  const documentLanguage = (document.documentElement.getAttribute('lang') ?? '').trim().toLowerCase().split('-')[0];
  const findings = [];
  const fields = [];
  const probes = [];
  const texts = [];
  const attributeTexts = [];
  const blocks = [];
  const inlineTargets = [];
  const counts = {};
  const add = (check, el, detail) => {
    counts[check] = (counts[check] ?? 0) + 1;
    if (counts[check] <= cfg.max) findings.push({ check, element: label(el), detail });
  };
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls ? `.${cls}` : ''}`;
  };
  const shown = (el, r, s) => r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0' && (s.clip === 'auto' || s.clip === '');
  const clippedByAncestor = (el) => {
    for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
      if (getComputedStyle(p).overflowX !== 'visible') return true;
    }
    return false;
  };
  // Content squeezed to nothing by a collapsed or transparent ancestor (closed details, an accordion at height 0, an opacity 0 wrapper) is not visible to the user.
  const collapsedByAncestor = (el) => {
    for (let p = el.parentElement; p && p !== document.documentElement; p = p.parentElement) {
      const ps = getComputedStyle(p);
      const pr = p.getBoundingClientRect();
      const closedDetails = p.tagName === 'DETAILS' && !p.open && !el.closest('summary');
      if (closedDetails || ps.contentVisibility === 'hidden' || ps.opacity === '0' || (ps.overflowY !== 'visible' && pr.height < 1) || (ps.overflowX !== 'visible' && pr.width < 1)) return true;
    }
    return false;
  };
  const ownTexts = (el) => [...el.childNodes].filter((n) => n.nodeType === Node.TEXT_NODE && n.textContent.trim()).map((n) => n.textContent.trim());
  const hasOwnText = (el) => ownTexts(el).length > 0;
  // Letters or digits written beside the link in its block: walk up through inline wrappers (strong, em, an inline li) to the first block.
  const textBeside = (el) => {
    for (let p = el.parentElement; p; p = p.parentElement) {
      if ([...p.childNodes].some((n) => n.nodeType === Node.TEXT_NODE && /[\p{L}\p{N}]/u.test(n.textContent))) return true;
      if (p === document.body || getComputedStyle(p).display !== 'inline') return false;
    }
    return false;
  };
  // The element or an inline ancestor of the text isolates it from the surrounding rtl run: bdi, dir=ltr, unicode-bidi isolate|plaintext|embed. Block elements never count:
  // the browser style sheet gives p, div and every [dir] element `unicode-bidi: isolate`, which isolates the paragraph from its neighbours, not the text inside it from its own sentence.
  const isolatedByAncestor = (el) => {
    for (let p = el; p && getComputedStyle(p).display === 'inline'; p = p.parentElement) {
      if (p.tagName === 'BDI' || p.getAttribute('dir') === 'ltr' || (!p.hasAttribute('dir') && ISOLATING_BIDI.test(getComputedStyle(p).unicodeBidi))) return true;
    }
    return false;
  };
  // An element inside `lang="en"` on a page in another language is written in that language on purpose.
  const otherLanguage = (el) => {
    const own = (el.closest('[lang]:not([lang=""])')?.getAttribute('lang') ?? '').trim().toLowerCase().split('-')[0];
    return own !== '' && own !== documentLanguage;
  };
  const keepsLatin = (el) => el.translate === false || otherLanguage(el) || Boolean(el.closest(KEEP_LATIN));
  const containerOf = (el) => el.parentElement ?? el.getRootNode().host ?? document.documentElement;
  // Words the user sees or hears that are not text nodes. The direction is the one of the containing element: a tel field is ltr by the browser style, its placeholder is not.
  const gatherAttributeTexts = (el) => {
    const type = (el.getAttribute('type') ?? '').toLowerCase();
    const found = [el.getAttribute('aria-label'), el.getAttribute('title')];
    if (el.matches('img,area,input[type=image]')) found.push(el.getAttribute('alt'));
    if (el.matches('input') && BUTTON_INPUTS.has(type)) found.push(el.getAttribute('value'));
    if (el.matches('input,textarea') && el.matches(':placeholder-shown')) found.push(el.getAttribute('placeholder'));
    const wanted = found.filter((text) => text?.trim());
    if (wanted.length === 0) return;
    const keepLatin = el.translate === false || otherLanguage(el) || Boolean(el.parentElement?.closest(KEEP_LATIN));
    const base = { element: label(el), visible: !collapsedByAncestor(el), direction: getComputedStyle(containerOf(el)).direction, keepLatin };
    for (const text of wanted) attributeTexts.push({ ...base, text: text.trim().slice(0, MAX_TEXT_LENGTH) });
  };
  const fieldFacts = (el, s) => {
    const placeholderStyle = getComputedStyle(el, '::placeholder');
    const emptyWithPlaceholder = el.matches(':placeholder-shown');
    const textLike = PROBE_TYPES.has(el.type);
    const probed = textLike && el.value === '';
    const fact = {
      element: label(el), type: el.getAttribute('type') ?? '', inputmode: el.getAttribute('inputmode') ?? '', autocomplete: el.getAttribute('autocomplete') ?? '', name: el.getAttribute('name') ?? '', id: el.id,
      ariaLabel: el.getAttribute('aria-label') ?? '', direction: textLike && !probed ? s.direction : null, probed, // null until the probe at the end of the audit has run, or for ever on a field that is not text-like
      contextDirection: getComputedStyle(containerOf(el)).direction, visible: true,
      placeholder: emptyWithPlaceholder ? (el.getAttribute('placeholder') ?? '').slice(0, MAX_TEXT_LENGTH) : '',
      placeholderDirection: placeholderStyle.direction || s.direction, placeholderAlign: placeholderStyle.textAlign,
    };
    if (probed) probes.push({ el, fact });
    fields.push(fact);
  };
  const interactive = 'a[href],button,input:not([type=hidden]),select,textarea,[role=button],[role=link],[role=tab],[role=menuitem],[role=checkbox],[role=switch],[role=radio]';
  const vw = document.documentElement.clientWidth;
  const root = document.documentElement;
  if (root.scrollWidth > vw) add('hscroll', root, `scrollWidth ${root.scrollWidth} > viewport ${vw}`);
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (!shown(el, r, s)) continue;
    if (el.matches('input,textarea')) fieldFacts(el, s);
    gatherAttributeTexts(el);
    if ((r.right > vw + 1 || r.left < -1) && s.position !== 'fixed' && !clippedByAncestor(el)) {
      add('offscreen', el, `x ${Math.round(r.left)}..${Math.round(r.right)} outside 0..${vw}`);
    }
    if (hasOwnText(el)) {
      const collapsed = collapsedByAncestor(el);
      const inCode = Boolean(el.closest('code,pre,kbd,samp,select,option'));
      const bidi = { direction: s.direction, isolated: s.direction === 'rtl' && isolatedByAncestor(el), keepLatin: keepsLatin(el) };
      if (el.tagName !== 'TEXTAREA') for (const text of ownTexts(el).slice(0, MAX_TEXTS_PER_ELEMENT)) texts.push({ element: label(el), text: text.slice(0, MAX_TEXT_LENGTH), visible: !collapsed, inCode, ...bidi });
      if (s.display !== 'inline') {
        const dirAuto = el.closest('[dir]')?.getAttribute('dir') === 'auto';
        blocks.push({ element: label(el), tag: el.tagName.toLowerCase(), text: ownTexts(el).join(' ').slice(0, MAX_TEXT_LENGTH), textAlign: s.textAlign, direction: s.direction, visible: !collapsed, dirAuto });
      }
      if (el.clientWidth > 0 && el.scrollWidth > el.clientWidth + 1 && s.textOverflow !== 'ellipsis') add('clipped-text', el, `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}`);
      if (vw < cfg.smallViewport && Number.parseFloat(s.fontSize) < cfg.minText) add('small-text', el, `${s.fontSize} < ${cfg.minText}px`);
    }
    if (el.matches(interactive) && (r.width < cfg.minTarget || r.height < cfg.minTarget)) {
      if (s.display !== 'inline') add('tap-target', el, `${Math.round(r.width)}x${Math.round(r.height)} < ${cfg.minTarget}x${cfg.minTarget}`);
      else inlineTargets.push({ element: label(el), width: r.width, height: r.height, siblingText: textBeside(el) }); // exempt by WCAG only inside running text: a hint
    }
  }
  // Fields inside open shadow roots (the walk above does not enter them): only their direction facts are gathered.
  const walkShadowFields = (host) => {
    for (const el of host.shadowRoot.querySelectorAll('*')) {
      if (el.matches('input,textarea')) {
        const r = el.getBoundingClientRect();
        const s = getComputedStyle(el);
        if (shown(el, r, s)) fieldFacts(el, s);
      }
      if (el.shadowRoot) walkShadowFields(el);
    }
  };
  for (const host of document.body.querySelectorAll('*')) if (host.shadowRoot) walkShadowFields(host);
  // Option text is in the DOM even when the list is closed (an option of a closed select has no box, so the walk above skipped it).
  for (const select of document.body.querySelectorAll('select')) {
    if (!shown(select, select.getBoundingClientRect(), getComputedStyle(select))) continue;
    const bidi = { direction: getComputedStyle(select).direction, isolated: false };
    for (const option of select.querySelectorAll('option')) {
      if (option.getBoundingClientRect().width > 0) continue; // an open list box was walked above
      for (const text of ownTexts(option).slice(0, MAX_TEXTS_PER_ELEMENT)) texts.push({ element: `${label(select)} option`, text: text.slice(0, MAX_TEXT_LENGTH), visible: true, inCode: true, keepLatin: keepsLatin(option), ...bidi });
    }
  }
  // Last, because it touches the page: an empty field is judged on its filled state, so give it a value, read the direction, put it back.
  if (probes.length > 0) {
    const swallow = (event) => event.stopImmediatePropagation();
    window.addEventListener('selectionchange', swallow, true);
    setTimeout(() => window.removeEventListener('selectionchange', swallow, true), SELECTION_GUARD_MS);
    for (const { el, fact } of probes) {
      const setValue = Object.getOwnPropertyDescriptor(el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype, 'value').set; // not the instance setter a framework may wrap
      try {
        setValue.call(el, PROBE_VALUE);
        fact.direction = el.value === PROBE_VALUE ? getComputedStyle(el).direction : null;
      } catch {
        fact.direction = null; // this field cannot take a value: it is not judged, and the other fields still are
      } finally {
        setValue.call(el, '');
      }
    }
  }
  return { scrollWidth: root.scrollWidth, clientWidth: vw, findings, fields, texts, attributeTexts, blocks, inlineTargets };
}

/**
 * Runs inside the page (`page.evaluate(collectImages, max)`). Collects the shown raster images - loaded `<img>` elements and the `url()` layers of
 * `background-image` and `mask-image` - for the `low-res-image` finding. The natural size of each is read by loading its URL (as Lighthouse does: an `<img>`
 * chosen from a `w` srcset reports a density-corrected naturalWidth, so the element's own value undercounts), from the browser cache. Invariant: self-contained
 * like auditInPage - no imports, module-level constants or closure variables (C3 exception: Playwright serialises it whole, so its helpers live inside it).
 * @param {number} max the most distinct URLs loaded per page (a bound on in-page work)
 * @returns {Promise<{images: {label: string, natural: number[], drawn: number[]|null, css: boolean, size: string|null, box: number[], svg: boolean,
 *   srcsetX: boolean, objectFit: string|null, rendering: string}[]}>} natural = [naturalWidth, naturalHeight]; drawn = the `<img>` size in CSS px (null for a CSS image);
 *   size = the layer's computed background-size or mask-size; box = the layer's origin box in CSS px
 */
export async function collectImages(max) {
  const LOAD_TIMEOUT_MS = 2000; // a URL that does not load in 2 s is skipped: one slow image must not stall the audit
  const SRCSET_X = / \d+(\.\d+)?x/; // Lighthouse's test for an x-descriptor srcset
  const LAYER_SEPARATOR = /,(?![^(]*\))/; // a comma outside url( ... ) and a gradient's parentheses
  const URL_LAYER = /^url\("(.*)"\)$/; // computed url() values are absolute and quoted
  // Copied from auditInPage: a serialised page function cannot share code with it.
  const label = (el) => {
    const cls = typeof el.className === 'string' ? el.className.trim().split(/\s+/).slice(0, 2).join('.') : '';
    return `${el.tagName.toLowerCase()}${el.id ? `#${el.id}` : ''}${cls ? `.${cls}` : ''}`;
  };
  const shown = (el, r, s) => r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.opacity !== '0' && (s.clip === 'auto' || s.clip === '');
  const isSvg = (url) => /^data:image\/svg\+xml[;,]/i.test(url) || /\.svg$/i.test(new URL(url, document.baseURI).pathname);
  const originBox = (r, s, origin) => {
    let [width, height] = [r.width, r.height];
    if (origin !== 'border-box') {
      width -= Number.parseFloat(s.borderLeftWidth) + Number.parseFloat(s.borderRightWidth);
      height -= Number.parseFloat(s.borderTopWidth) + Number.parseFloat(s.borderBottomWidth);
    }
    if (origin === 'content-box') {
      width -= Number.parseFloat(s.paddingLeft) + Number.parseFloat(s.paddingRight);
      height -= Number.parseFloat(s.paddingTop) + Number.parseFloat(s.paddingBottom);
    }
    return [width, height];
  };
  // Detached from the DOM: the page must not change before the screenshot.
  const naturalSize = (url) => new Promise((resolve) => {
    const image = new Image();
    const timer = setTimeout(() => resolve(null), LOAD_TIMEOUT_MS);
    image.onload = () => {
      clearTimeout(timer);
      resolve(image.naturalWidth > 0 && image.naturalHeight > 0 ? [image.naturalWidth, image.naturalHeight] : null);
    };
    image.onerror = () => {
      clearTimeout(timer);
      resolve(null);
    };
    image.src = url;
  });
  // A lazy, unloaded or broken image has no natural size, and loading it here would defeat the lazy loading.
  const imgEntries = (el, s) => {
    if (el.tagName !== 'IMG' || !el.complete || el.naturalWidth === 0 || !el.currentSrc) return [];
    const image = { label: label(el), drawn: [el.width, el.height], css: false, size: null, box: [el.width, el.height], srcsetX: SRCSET_X.test(el.srcset), objectFit: s.objectFit, rendering: s.imageRendering };
    return [{ url: el.currentSrc, image }];
  };
  // In current Chromium `-webkit-mask-*` is an alias of `mask-*`, so reading one avoids a double count; `??` covers an engine without the unprefixed name.
  const cssEntries = (el, r, s) => {
    const sources = [
      { image: s.backgroundImage, size: s.backgroundSize, origin: s.backgroundOrigin },
      { image: s.maskImage ?? s.webkitMaskImage, size: s.maskSize ?? s.webkitMaskSize, origin: s.maskOrigin ?? s.webkitMaskOrigin },
    ];
    const entries = [];
    for (const { image, size, origin } of sources) {
      if (!image || image === 'none' || image.includes('image-set(')) continue;
      const sizes = size.split(',');
      const origins = origin.split(',');
      // CSS repeats a shorter size or origin list for the remaining layers, hence `% length`.
      image.split(LAYER_SEPARATOR).forEach((layer, i) => {
        const match = URL_LAYER.exec(layer.trim());
        if (!match) return;
        const box = originBox(r, s, origins[i % origins.length].trim());
        entries.push({ url: match[1], image: { label: label(el), drawn: null, css: true, size: sizes[i % sizes.length].trim(), box, srcsetX: false, objectFit: null, rendering: s.imageRendering } });
      });
    }
    return entries;
  };
  const pending = [];
  for (const el of document.body.querySelectorAll('*')) {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    if (!shown(el, r, s)) continue;
    pending.push(...imgEntries(el, s), ...cssEntries(el, r, s));
  }
  const urls = [...new Set(pending.map((entry) => entry.url))].slice(0, max);
  const naturalSizes = new Map(await Promise.all(urls.map(async (url) => [url, await naturalSize(url)])));
  const images = pending.filter(({ url }) => naturalSizes.get(url)).map(({ url, image }) => ({ ...image, natural: naturalSizes.get(url), svg: isSvg(url) }));
  return { images };
}
