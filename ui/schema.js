/* Checks JSON against a JSON Schema kept in local files. Exposes window.MarviteSchema. */
(function () {
  'use strict';

  const MAX_FILES = 50;
  // Any address will do: schemas refer to each other by address, and these stand for files.
  const BASE = 'https://schema.local';
  const META = /^https?:\/\/json-schema\.org\//;

  const draftOf = (schema) => {
    const m = /draft-0?(4|7)|draft\/(2019-09|2020-12)/.exec((schema && schema.$schema) || '');
    return m ? m[1] || m[2] : '2020-12';
  };

  function refsIn(node, out = []) {
    if (Array.isArray(node)) node.forEach((x) => refsIn(x, out));
    else if (node && typeof node === 'object') {
      if (typeof node.$ref === 'string') out.push(node.$ref);
      Object.values(node).forEach((x) => refsIn(x, out));
    }
    return out;
  }

  /**
   * Loads a schema and the files it refers to.
   * read(path) → promise of a file's text · resolve(path, relative) → path next to another one
   */
  async function load(path, { read, resolve }) {
    const parse = async (file) => {
      try {
        return JSON.parse(await read(file));
      } catch (e) {
        throw new Error(`${file.split(/[\\/]/).pop()}: ${e.message || e}`);
      }
    };
    const root = await parse(path);
    if (root === null || (typeof root !== 'object' && typeof root !== 'boolean') || Array.isArray(root)) throw new Error('This file is not a JSON schema');
    if (typeof root === 'object' && !root.$id && !root.id) root.$id = BASE + encodeURI('/' + path.replace(/\\/g, '/').replace(/^\//, ''));
    const validator = new window.JsonSchema.Validator(root, draftOf(root), false);
    const files = [path];
    const seen = new Set([typeof root === 'object' ? new URL(root.$id || root.id, BASE).href.split('#')[0] : '']);
    const follow = async (schema, file, base) => {
      for (const ref of new Set(refsIn(schema))) {
        const url = new URL(ref, base).href.split('#')[0];
        if (seen.has(url) || ref.startsWith('#')) continue;
        seen.add(url);
        // Schemas on the web are not fetched; using one reports it as missing.
        if (/^[a-z][a-z0-9+.-]*:/i.test(ref) || files.length >= MAX_FILES) continue;
        const next = resolve(file, decodeURI(ref.split('#')[0]));
        const sub = await parse(next).catch(() => null);
        if (!sub) continue;
        files.push(next);
        validator.addSchema(sub, url);
        await follow(sub, next, url);
      }
    };
    if (typeof root === 'object') await follow(root, path, new URL(root.$id || root.id, BASE).href);
    return { files, validate: (value) => check(validator, value) };
  }

  /** Problems as { path: [keys and indexes], message }, without the ones that only repeat a deeper one. */
  function check(validator, value) {
    let result;
    try {
      result = validator.validate(value);
    } catch (e) {
      const m = /Unresolved \$ref "([^"]*)"/.exec(e.message);
      throw new Error(m ? `The schema refers to ${m[1].replace(BASE, '')}, which isn't available` : e.message);
    }
    if (result.valid) return [];
    const errors = result.errors.map((e) => ({ at: e.instanceLocation, where: e.keywordLocation, keyword: e.keyword, message: e.error === 'False boolean schema.' ? "This isn't allowed by the schema." : e.error }));
    // "Property x does not match schema" is said again, better, by the error inside it.
    const seen = new Set();
    return errors
      .filter((e) => !errors.some((o) => o !== e && (o.where.startsWith(e.where + '/') || (e.keyword === 'additionalProperties' && o.where === e.where && o.at !== e.at)) && !['anyOf', 'oneOf', 'not', 'if'].includes(e.keyword)))
      .filter((e) => !/\/(anyOf|oneOf)\/\d+\//.test(e.where))
      .filter((e) => !seen.has(e.at + e.message) && seen.add(e.at + e.message))
      .map((e) => ({
        path: e.at.split('/').slice(1).map((p) => decodeURIComponent(p).replace(/~1/g, '/').replace(/~0/g, '~')),
        message: e.message,
      }));
  }

  window.MarviteSchema = { load, isMeta: (url) => META.test(url), isWeb: (url) => /^https?:/i.test(url) };
})();
