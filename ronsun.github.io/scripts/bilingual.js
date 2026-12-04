/* global hexo */
'use strict';

// Bilingual site: Chinese at the site root, English under /en/.
//
// The language of a post or page comes from its path: `en/...` is English,
// anything else is Chinese. (`page.lang` can't be used: Hexo's i18n filter fills
// it in on every page.) An English post is the translation of the Chinese post
// at the same path without `en/`, e.g. en/content/x.html <-> content/x.html.
//
// - Generators (post, index, archive, tag, category) run once per language over
//   that language's posts, so listings and prev/next never mix languages.
//   English listings go to /en/, /en/archives/, /en/tags/..., /en/categories/...
// - While rendering, `site` only holds the page's language (sidebar counts, tag
//   cloud, category list), English pages use `menu_en` from _config.next.yml and
//   link tags/categories/archives to /en/, and translated posts get
//   `page.alternates = { zh, en, current }` (used by source/_data/head.njk, post-meta.njk).

const EN = 'en/';
const isEn = path => path.replace(/^\/+/, '').startsWith(EN);
const langOf = path => (isEn(path) ? 'en' : 'zh');

// Language view of a locals object (generator `locals`, template `site`).
// Tags/categories become facades of the real documents whose `posts`/`length`
// count only this language and whose `path` is under en/ for English, so the
// stock generators and helpers (tagcloud, list_categories) work on them as is.
const views = new WeakMap();
function localsFor(locals, lang) {
  if (!views.has(locals)) views.set(locals, {});
  const cache = views.get(locals);
  if (cache[lang]) return cache[lang];

  const inLang = posts => posts.filter(post => langOf(post.path) === lang);
  const taxonomy = (items, model) => new (hexo.model(model).Query)(items.toArray()
    .map(item => ({ item, posts: inLang(item.posts) }))
    .filter(({ posts }) => posts.length)
    .map(({ item, posts }) => Object.create(item, {
      posts: { value: posts },
      length: { value: posts.length, enumerable: true },
      path: { value: (lang === 'en' ? EN : '') + item.path, enumerable: true }
    })));

  return (cache[lang] = Object.assign({}, locals, {
    posts: inLang(locals.posts),
    tags: taxonomy(locals.tags, 'Tag'),
    categories: taxonomy(locals.categories, 'Category')
  }));
}

// Plugin generators load in no guaranteed order relative to scripts, so wrap
// them once everything is loaded.
hexo.extend.filter.register('after_init', () => {
  const { config } = hexo;
  const englishConfig = {
    index: { index_generator: Object.assign({}, config.index_generator, { path: 'en' }) },
    archive: { archive_dir: EN + config.archive_dir }
  };
  for (const name of ['post', 'index', 'archive', 'tag', 'category']) {
    const original = hexo.extend.generator.get(name);
    hexo.extend.generator.register(name, function (locals) {
      const enCtx = Object.create(this, { config: { value: Object.assign({}, config, englishConfig[name]) } });
      return Promise.all([
        original.call(this, localsFor(locals, 'zh')),
        original.call(enCtx, localsFor(locals, 'en'))
      ]).then(([zh, en]) => [].concat(zh || [], en || []));
    });
  }
});

let enTheme = {};
hexo.extend.filter.register('template_locals', locals => {
  const { page, path, site, theme } = locals;
  const lang = langOf(path);
  locals.site = localsFor(site, lang);

  if (page.__post) {
    const zh = path.replace(/^\/*en\//, '');
    const en = EN + zh;
    // `path` is virtual (findOne can't query it) and keeps a leading `/` when set by front-matter `permalink`.
    const exists = p => site.posts.some(post => post.path.replace(/^\/+/, '') === p);
    if (exists(zh) && exists(en)) page.alternates = { zh, en, current: lang };
  }

  if (lang === 'en' && theme.menu_en) {
    // NexT renders the menu from `main_menu`, which it builds from `menu` at startup.
    if (enTheme.base !== theme) {
      const main_menu = Object.entries(theme.menu_en).map(([name, value]) => {
        const [itemPath, icon] = value.split('||').map(v => v.trim());
        return { path: itemPath, name, icon, children: [] };
      });
      enTheme = { base: theme, theme: Object.assign({}, theme, { menu: theme.menu_en, main_menu }) };
    }
    locals.theme = enTheme.theme;
  }
  return locals;
});

// On English pages, tag/category/archive links (post meta, sidebar) go to /en/.
const urlFor = hexo.extend.helper.get('url_for');
const listing = new RegExp(`^/*((?:${[hexo.config.tag_dir, hexo.config.category_dir, hexo.config.archive_dir].join('|')})/.*)`);
hexo.extend.helper.register('url_for', function (path, options) {
  if (typeof path === 'string' && isEn(this.path)) path = path.replace(listing, EN + '$1');
  return urlFor.call(this, path, options);
});

// NexT caches the menu and sidebar by partial path alone; cache them per language.
const fragmentCache = hexo.extend.helper.get('fragment_cache');
hexo.extend.helper.register('fragment_cache', function (id, fn) {
  return fragmentCache.call(this, `${langOf(this.path)}:${id}`, fn);
});
