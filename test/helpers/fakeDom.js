/**
 * Minimal DOM stand-in for the leaderboard view/controller tests. It
 * implements only what src/game/leaderboardView.js and
 * leaderboardController.js use (createElement, fragments, textContent,
 * classes, attributes, dataset, events). No innerHTML on purpose: the
 * production code must never need it.
 */

class FakeNode {
  constructor(doc, tagName) {
    this.ownerDocument = doc;
    this.tagName = tagName ? tagName.toUpperCase() : '#fragment';
    this.childNodes = [];
    this.parentNode = null;
    this.className = '';
    this.attributes = {};
    this.dataset = {};
    this.hidden = false;
    this.disabled = false;
    this.title = '';
    this.type = '';
    this.value = '';
    this._text = '';
    this._listeners = {};
    this.id = '';
  }

  get firstChild() { return this.childNodes[0] || null; }
  get children() { return this.childNodes.filter((n) => n.tagName !== '#text'); }
  get options() { return this.children.filter((n) => n.tagName === 'OPTION'); }
  get classList() {
    const self = this;
    return { contains: (c) => self.className.split(/\s+/).includes(c) };
  }

  appendChild(node) {
    if (node.tagName === '#fragment') {
      for (const c of [...node.childNodes]) this.appendChild(c);
      node.childNodes = [];
      return node;
    }
    if (node.parentNode) node.parentNode.removeChild(node);
    node.parentNode = this;
    this.childNodes.push(node);
    return node;
  }

  removeChild(node) {
    const i = this.childNodes.indexOf(node);
    if (i >= 0) this.childNodes.splice(i, 1);
    node.parentNode = null;
    return node;
  }

  set textContent(v) {
    this.childNodes = [];
    this._text = String(v);
  }

  get textContent() {
    return this._text + this.childNodes.map((c) => c.textContent).join('');
  }

  setAttribute(k, v) { this.attributes[k] = String(v); }
  getAttribute(k) { return Object.hasOwn(this.attributes, k) ? this.attributes[k] : null; }

  addEventListener(type, fn) {
    (this._listeners[type] ||= []).push(fn);
  }

  dispatch(type, extra = {}) {
    let stopped = false;
    const evt = {
      type,
      target: extra.target || this,
      preventDefault() {},
      stopPropagation() { stopped = true; },
      ...extra,
    };
    for (const fn of this._listeners[type] || []) fn(evt);
    return { stopped };
  }

  focus() { this.ownerDocument.activeElement = this; }

  closest(selector) {
    // supports 'button[data-value]'
    let n = this;
    while (n) {
      if (selector === 'button[data-value]' && n.tagName === 'BUTTON' && n.dataset.value !== undefined) return n;
      n = n.parentNode;
    }
    return null;
  }

  /** Depth-first search by class name (test helper, not a DOM API). */
  findAll(cls) {
    const out = [];
    const walk = (n) => {
      for (const c of n.childNodes) {
        if (c.className && c.className.split(/\s+/).includes(cls)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
}

export function createFakeDocument(ids = []) {
  const doc = {
    activeElement: null,
    _byId: new Map(),
    _byClass: new Map(),
    createElement(tag) { return new FakeNode(doc, tag); },
    createDocumentFragment() { return new FakeNode(doc, null); },
    getElementById(id) { return doc._byId.get(id) || null; },
    querySelector(sel) { return sel.startsWith('.') ? doc._byClass.get(sel.slice(1)) || null : null; },
  };
  for (const spec of ids) {
    const [id, tag = 'div'] = Array.isArray(spec) ? spec : [spec];
    const node = new FakeNode(doc, tag);
    node.id = id;
    doc._byId.set(id, node);
  }
  return doc;
}

export function addClassElement(doc, cls, tag = 'div') {
  const node = new FakeNode(doc, tag);
  node.className = cls;
  doc._byClass.set(cls, node);
  return node;
}

export function createMemoryStorage(initial = {}) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => { map.set(k, String(v)); },
    removeItem: (k) => { map.delete(k); },
    _map: map,
  };
}

export const LEADERBOARD_DOM_IDS = [
  'lbStatusPill', ['lbRefreshBtn', 'button'], 'lbPeriodTabs', 'lbCategoryTabs', ['lbCarFilter', 'select'],
  'lbRecords', 'lbNotice', ['lbPodium', 'ol'], ['lbTable', 'ol'], ['lbLoadMore', 'button'], 'lbFootNote',
  'lbResult', 'lbResPbBadge', 'lbResFinal', 'lbResPrev', 'lbResRank', 'lbResImprove',
  ['lbSubmitForm', 'form'], ['lbNameInput', 'input'], ['lbSubmitBtn', 'button'], 'lbSubmitStatus',
];
