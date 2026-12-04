/* global hexo */
'use strict';

// Bilingual site partitioning: Chinese (default, site root) and English (under /en/).
//
// One rule decides the language of everything: a path that starts with `en/` is
// English, anything else is Chinese. That covers posts (their permalink), the
// generated listing pages and the pages under source/en/. `page.lang` cannot be
// used for this, because Hexo's i18n filter fills it in (with `config.language`)
// on every page, Chinese ones included.
//
// What this script does:
//   1. Listing generators (index, archive, tag, category) run once per language,
//      each over only that language's posts. English output lives under /en/:
//      /en/, /en/archives/, /en/tags/<tag>/, /en/categories/<cat>/.
//   2. Post prev/next navigation only links posts of the same language.
//   3. While rendering, `site.posts/tags/categories` are swapped for the current
//      language's view, so sidebar counts, the tag cloud and the category list
//      only show (and count) that language.
//   4. On English pages, links to tags/categories/archives point to the /en/
//      versions, and the menu comes from `menu_en` in _config.next.yml.
//   5. Fragment-cached partials (menu, sidebar, ...) are cached per language.

const EN = 'en';
const ZH = 'zh';
const EN_PREFIX = 'en/';

const langOfPath = path => (typeof path === 'string' && path.replace(/^\/+/, '').startsWith(EN_PREFIX) ? EN : ZH);
const postsOf = (posts, lang) => posts.filter(post => langOfPath(post.path) === lang);

// A language view of a Tag / Category collection. Each kept item is a facade that
// inherits everything from the real document (name, slug, parent, _id, ...) but
// overrides `posts` and `length` with this language's posts only, and `path` with
// the /en/ path for English. Items with no post in this language are dropped.
// The original generators and helpers (tag/category generators, tagcloud,
// list_categories) only read these fields, so they work on the view unchanged.
function taxonomyView(collection, lang, modelName) {
  const items = [];
  collection.forEach(item => {
    const posts = postsOf(item.posts, lang);
    if (!posts.length) return;
    items.push(Object.create(item, {
      posts: { value: posts },
      length: { value: posts.length, enumerable: true },
      path: { value: lang === EN ? EN_PREFIX + item.path : item.path, enumerable: true }
    }));
  });
  return new (hexo.model(modelName).Query)(items);
}

// Language views of a locals object (`site` in templates, `locals` in generators).
// Built once per object and language; Hexo creates fresh locals on each generate.
const viewCache = new WeakMap();
function localsFor(locals, lang) {
  let views = viewCache.get(locals);
  if (!views) viewCache.set(locals, views = {});
  if (!views[lang]) {
    views[lang] = Object.assign({}, locals, {
      posts: postsOf(locals.posts, lang),
      tags: taxonomyView(locals.tags, lang, 'Tag'),
      categories: taxonomyView(locals.categories, lang, 'Category')
    });
  }
  return views[lang];
}

// --- 1 & 2. Generators -------------------------------------------------------

// Run a listing generator once per language. The English run sees only English
// posts/tags/categories and a config whose output directories live under en/.
function partitionGenerator(name, englishConfig) {
  const original = hexo.extend.generator.get(name);
  if (!original) {
    hexo.log.warn(`[bilingual] generator "${name}" not found; its pages are not split by language.`);
    return;
  }
  hexo.extend.generator.register(name, function (locals) {
    const enCtx = Object.create(this, { config: { value: Object.assign({}, this.config, englishConfig(this.config)) } });
    return Promise.all([
      original.call(this, localsFor(locals, ZH)),
      original.call(enCtx, localsFor(locals, EN))
    ]).then(([zh, en]) => [].concat(zh || [], en || []));
  });
}

// The built-in post generator chains prev/next across all posts. Re-chain them
// per language, on the same post objects it hands to the router.
function relinkPostNavigation() {
  const original = hexo.extend.generator.get('post');
  hexo.extend.generator.register('post', function (locals) {
    return original.call(this, locals).then(routes => {
      const posts = routes.filter(route => route.data && route.data.__post).map(route => route.data);
      for (const lang of [ZH, EN]) {
        const chain = posts.filter(post => langOfPath(post.path) === lang); // already sorted by -date
        chain.forEach((post, i) => {
          post.prev = chain[i - 1];
          post.next = chain[i + 1];
        });
      }
      return routes;
    });
  });
}

// Plugin generators (index/archive/tag/category) and these scripts load in no
// guaranteed order, so wrap them once everything is loaded.
hexo.extend.filter.register('after_init', () => {
  relinkPostNavigation();
  partitionGenerator('index', config => ({
    index_generator: Object.assign({}, config.index_generator, { path: EN })
  }));
  partitionGenerator('archive', config => ({ archive_dir: EN_PREFIX + config.archive_dir }));
  // Tag/category pages are written to each item's `path`, which the English view
  // already prefixes with en/, so no config change is needed.
  partitionGenerator('tag', () => ({}));
  partitionGenerator('category', () => ({}));
});

// --- 3 & 4. Rendering ----------------------------------------------------------

// NexT renders the menu from `main_menu`, which it builds from `menu` at startup.
// Build the English one the same way (flat menu only) from `menu_en`.
const enThemeCache = new WeakMap();
function englishTheme(theme) {
  if (!theme.menu_en) return theme;
  if (!enThemeCache.has(theme)) {
    const main_menu = Object.entries(theme.menu_en).map(([name, value]) => {
      const [path, icon] = String(value).split('||').map(v => v.trim());
      return { parent: undefined, children: [], path, name, icon };
    });
    enThemeCache.set(theme, Object.assign({}, theme, { menu: theme.menu_en, main_menu }));
  }
  return enThemeCache.get(theme);
}

hexo.extend.filter.register('template_locals', locals => {
  const lang = langOfPath(locals.path);
  locals.site = localsFor(locals.site, lang);
  if (lang === EN) locals.theme = englishTheme(locals.theme);
  return locals;
});

// On English pages, send tag/category/archive links (post meta, post footer tags,
// sidebar counters, ...) to the English listings.
const originalUrlFor = hexo.extend.helper.get('url_for');
hexo.extend.helper.register('url_for', function (path, options) {
  if (typeof path === 'string' && langOfPath(this.path) === EN) {
    const relative = path.replace(/^\/+/, '');
    const isLocal = !/^([a-z][a-z\d+.-]*:)?\/\//i.test(path) && !path.startsWith('#');
    const listingDirs = [this.config.tag_dir, this.config.category_dir, this.config.archive_dir]
      .map(dir => dir.replace(/^\/+|\/+$/g, '') + '/');
    if (isLocal && listingDirs.some(dir => relative === dir.slice(0, -1) || relative.startsWith(dir))) {
      path = EN_PREFIX + relative;
    }
  }
  return originalUrlFor.call(this, path, options);
});

// --- 5. Fragment cache ---------------------------------------------------------

// NexT caches the menu and sidebar (which hold language-specific links and
// counts) by partial path alone; keep a separate copy per language.
const originalFragmentCache = hexo.extend.helper.get('fragment_cache');
hexo.extend.helper.register('fragment_cache', function (id, fn) {
  return originalFragmentCache.call(this, `${langOfPath(this.path)}:${id}`, fn);
});
