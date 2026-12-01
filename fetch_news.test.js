const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    extractArticleContent,
    cleanupSnippet,
    cleanupSourceDescription,
    parseTranslations,
    parseFeedRows,
    validateFeedBundles,
    attachFeedMetadata,
    buildSourceData,
    loadPreviousArticles,
    retainFailedFeedArticles,
    filterArticles,
    buildLatestFeed
} = require('./fetch_news');

test('previous source files retain items outside the limited Latest news file', t => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmag-previous-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const sources = path.join(dir, 'sources');
    fs.mkdirSync(sources);
    fs.writeFileSync(path.join(dir, 'stats.json'), JSON.stringify({
        __meta: {}, source: { file: 'source.json' }
    }));
    fs.writeFileSync(path.join(sources, 'source.json'), JSON.stringify([{ title: 'older item' }]));
    fs.writeFileSync(path.join(dir, 'data.json'), JSON.stringify([{ title: 'latest item' }]));
    assert.deepEqual(loadPreviousArticles(sources, path.join(dir, 'stats.json'), path.join(dir, 'data.json'))
        .map(article => article.title), ['older item', 'latest item']);
});

test('source data keeps all feed items while Latest news alone is limited', () => {
    const now = new Date('2026-11-29T12:00:00Z');
    const feed = { feedId: 'original', bundleId: 'original', nameChecked: 'Source',
        lang: 'en', scope: 'World', category: 'Topic' };
    const articles = Array.from({ length: 1200 }, (_, i) => ({
        feedId: feed.feedId, bundleId: feed.bundleId, sourceTitle: feed.nameChecked,
        link: `https://example.test/article?id=${i}`, pubDate: '2026-11-28T12:00:00Z'
    }));
    const filtered = filterArticles(articles, now);
    const { articlesBySource } = buildSourceData(filtered, [feed], now);
    assert.equal(Object.values(articlesBySource)[0].length, 1200);
    assert.equal(buildLatestFeed(filtered).length, 1000);
});

test('deduplication is per feed, retaining distinct query URLs and shared bundle links', () => {
    const article = { sourceTitle: 'Source', feedId: 'first', link: 'https://example.test/?id=1',
        pubDate: '2026-11-28T12:00:00Z' };
    const result = filterArticles([
        article, { ...article, link: `${article.link}#section` },
        { ...article, link: 'https://example.test/?id=2' },
        { ...article, feedId: 'second' },
        { ...article, link: 'https://example.test/undated', pubDate: null }
    ], new Date('2026-11-29T12:00:00Z'));
    assert.equal(result.length, 4);
    assert.deepEqual(result.map(item => item.feedId), ['first', 'first', 'second', 'first']);
    assert.equal(buildLatestFeed(result).at(-1).pubDate, null);
});

test('only failed feeds retain their previously saved articles', () => {
    const old = [
        { feedId: 'failed', sourceTitle: 'Failed', originalRssUrl: 'https://example.test/failed', title: 'old failed' },
        { feedId: 'success', sourceTitle: 'Success', originalRssUrl: 'https://example.test/success', title: 'old success' },
        { sourceTitle: 'Legacy', originalRssUrl: 'https://example.test/legacy', title: 'old legacy' }
    ];
    const failed = [
        { feedId: 'failed', nameChecked: 'Failed', rssUrl: 'https://example.test/failed' },
        { feedId: 'legacy', nameChecked: 'Legacy', rssUrl: 'https://example.test/legacy' }
    ];
    assert.deepEqual(retainFailedFeedArticles(old, failed).map(article => article.title), ['old failed', 'old legacy']);
});

test('articles saved with shifted boolean IDs recover their feed before failed-feed retention', t => {
    const warn = t.mock.method(console, 'warn', () => {});
    const feeds = [
        { feedId: 'root', bundleId: 'root', nameChecked: 'Source', lang: 'en', rssUrl: 'https://example.test/feed' },
        { feedId: 'other', bundleId: 'other', nameChecked: 'Other', lang: 'en', rssUrl: 'https://example.test/other' }
    ];
    const articles = [
        { feedId: 'FALSE', bundleId: '', sourceTitle: 'Source', lang: 'en', originalRssUrl: feeds[0].rssUrl },
        { feedId: 'TRUE', bundleId: '', sourceTitle: 'Other', lang: 'en', originalRssUrl: feeds[1].rssUrl },
        { feedId: 'FALSE', bundleId: '', sourceTitle: 'Source', lang: 'en', originalRssUrl: 'https://example.test/wrong' }
    ];
    attachFeedMetadata(articles, feeds);
    assert.deepEqual(articles.map(article => article.feedId), ['root', 'other', 'FALSE']);
    assert.deepEqual(retainFailedFeedArticles(articles, [feeds[0]]), [articles[0]]);
    assert.equal(warn.mock.callCount(), 1);
});

test('translation import preserves paragraphs and quoted punctuation', () => {
    const csv = [
        'Group,Key,en,fi',
        'ui,ui.welcome,Welcome,Tervetuloa',
        'ui,ui.openmag_intro,"First, ""quoted"" paragraph.\n\nSecond paragraph.","Ensin.\n\nSitten."',
        'ui,ui.empty,,'
    ].join('\r\n');
    assert.deepEqual(parseTranslations(csv), {
        en: { 'ui.welcome': 'Welcome', 'ui.openmag_intro': 'First, "quoted" paragraph.\n\nSecond paragraph.', 'ui.empty': '' },
        fi: { 'ui.welcome': 'Tervetuloa', 'ui.openmag_intro': 'Ensin.\n\nSitten.', 'ui.empty': '' }
    });
    assert.throws(() => parseTranslations('<html>Not a sheet</html>'), /Invalid translations sheet header/);
});

test('translation import preserves topic row order, including empty language cells', () => {
    const csv = [
        'Group,Key,en,fi',
        'cat,cat.second,Second,Toinen',
        'cat,cat.second_sub,Description,Kuvaus',
        'cat,cat.first,,Ensimmäinen'
    ].join('\n');
    const translations = JSON.parse(JSON.stringify(parseTranslations(csv)));
    assert.deepEqual(Object.keys(translations.en), ['cat.second', 'cat.second_sub', 'cat.first']);
    assert.deepEqual(Object.keys(translations.fi), ['cat.second', 'cat.second_sub', 'cat.first']);
});

test('sheet website URLs are kept for source links while RSS URLs and original IDs remain available', () => {
    const feeds = parseFeedRows([
        ['Topic', 'Original', '', '', 'Original', '', 'fi', 'Europe', '', 'root', ''].join('\t'),
        ['Topic', 'Version', 'https://example.com/feed', 'https://example.com/news', 'Version', '', 'en', 'Europe', '', 'child', 'root'].join('\t')
    ]);
    validateFeedBundles(feeds);
    assert.deepEqual(feeds.map(feed => [feed.rssUrl, feed.websiteUrl, feed.bundleId]), [
        ['', '', 'root'],
        ['https://example.com/feed', 'https://example.com/news', 'root']
    ]);
    assert.ok(feeds.every(feed => !('scrapeUrl' in feed)));
});

test('source sheet supports moving the logo column before negative logo without changing bundle IDs', () => {
    const oldHeader = 'Category/Folder\tFeed name\tRSS URL default (en)\tWebsite URL\tName\tDescription\tLanguage\tScope\tNegative logo\tID\tParent (original language)\tlogo';
    const newHeader = 'Category/Folder\tFeed name\tRSS URL default (en)\tWebsite URL\tName\tDescription\tLanguage\tScope\tlogo\tNegative logo\tID\tParent (original language)';
    const common = ['Topic', 'Version', 'https://example.com/feed', 'https://example.com', 'Version', '', 'en', 'Europe'];
    const oldRow = [...common, 'TRUE', 'child', 'root', 'https://example.com/logo.png'].join('\t');
    const newRow = [...common, 'https://example.com/logo.png', 'TRUE', 'child', 'root'].join('\t');
    const [oldFeed] = parseFeedRows([oldRow], oldHeader);
    const [newFeed] = parseFeedRows([newRow], newHeader);
    assert.deepEqual(newFeed, oldFeed);
    assert.deepEqual([newFeed.logoUrl, newFeed.isDarkLogo, newFeed.feedId, newFeed.parentId],
        ['https://example.com/logo.png', true, 'child', 'root']);
    assert.throws(() => parseFeedRows([newRow], 'unexpected header'), /Invalid source sheet columns/);
});

test('invalid manual logos fall back to automatic discovery and retained articles use current manual logos', t => {
    const warn = t.mock.method(console, 'warn', () => {});
    const feeds = parseFeedRows([
        ['Topic', 'Source', 'https://example.com/feed', '', 'Source', '', 'en', 'World', 'TRUE', 'root', '', 'javascript:alert(1)'].join('\t')
    ]);
    assert.equal(feeds[0].logoUrl, '');
    assert.equal(warn.mock.callCount(), 1);
    feeds[0].logoUrl = 'https://example.com/manual.png';
    feeds[0].bundleId = 'root';
    const articles = [{ feedId: 'root', sourceLogo: 'https://example.com/old.png', isDarkLogo: false }];
    attachFeedMetadata(articles, feeds);
    assert.equal(articles[0].sourceLogo, feeds[0].logoUrl);
    assert.equal(articles[0].isDarkLogo, true);
});

test('source metadata uses current sheet website URLs for retained articles and each bundle variant', () => {
    const feeds = parseFeedRows([
        ['Topic', 'Original', 'https://example.com/fi/feed', 'https://example.com/fi/', 'Original', '', 'fi', 'Europe', '', 'root', ''].join('\t'),
        ['Topic', 'Version', 'https://example.com/en/feed', 'https://example.com/en/?section=news', 'Version', '', 'en', 'Europe', '', 'child', 'root'].join('\t')
    ]);
    validateFeedBundles(feeds);
    const retained = [{ feedId: 'root', bundleId: 'root', sourceTitle: 'Original', lang: 'fi',
        originalRssUrl: feeds[0].rssUrl, link: 'https://example.com/fi/article' }];
    const { sourceStats } = buildSourceData(retainFailedFeedArticles(retained, [feeds[0]]), feeds, new Date());
    assert.equal(sourceStats['bundle:root'].websiteUrl, 'https://example.com/fi/');
    assert.deepEqual(sourceStats['bundle:root'].variants.map(({ id, websiteUrl, count }) => ({ id, websiteUrl, count })), [
        { id: 'root', websiteUrl: 'https://example.com/fi/', count: 1 },
        { id: 'child', websiteUrl: 'https://example.com/en/?section=news', count: 0 }
    ]);
});

test('unbundled sources use the sheet website URL even when no feed ID is available', () => {
    const feeds = parseFeedRows([
        ['Topic', 'Source', 'https://example.com/feed', 'https://example.com/site/', 'Source', '', 'en', 'World'].join('\t')
    ]);
    const articles = [{ sourceTitle: 'Source', lang: 'en', originalRssUrl: feeds[0].rssUrl,
        link: 'https://example.com/site/article' }];
    const { sourceStats } = buildSourceData(articles, feeds, new Date());
    assert.equal(sourceStats.Source.websiteUrl, 'https://example.com/site/');
});

test('extractArticleContent keeps whole paragraphs when truncating HTML and snippets', () => {
    const html = [
        '<div>',
        '<p>First paragraph has enough words to stand on its own.</p>',
        '<p>Second paragraph stays complete too.</p>',
        '<p>Third paragraph should not fit.</p>',
        '</div>'
    ].join('');

    const result = extractArticleContent(html, {
        maxHtmlLength: 90,
        maxSnippetLength: 90
    });

    assert.match(result.content, /<p>First paragraph has enough words to stand on its own\.<\/p>/);
    assert.match(result.content, /<p>Second paragraph stays complete too\.<\/p>/);
    assert.doesNotMatch(result.content, /Third paragraph should not fit/);
    assert.equal(
        result.snippet,
        'First paragraph has enough words to stand on its own.\n\nSecond paragraph stays complete too.'
    );
});

test('extractArticleContent falls back to safe paragraph HTML when feeds have no paragraph markup', () => {
    const html = `<div>${'Word '.repeat(80)}<strong>tail</strong></div>`;
    const result = extractArticleContent(html, {
        maxHtmlLength: 60,
        maxSnippetLength: 60
    });

    assert.match(result.content, /^<p>Word /);
    assert.match(result.content, /<\/p>$/);
    assert.doesNotMatch(result.content, /<strong>/);
    assert.ok(result.snippet.length <= 60);
});

test('cleanupSnippet removes boilerplate and keeps meaningful excerpt text', () => {
    const result = cleanupSnippet(
        'Meaningful opening paragraph.\n\nThe post Example article appeared first on Example Source.',
        { title: 'Example article', maxLength: 200 }
    );
    assert.equal(result, 'Meaningful opening paragraph.');
});

test('cleanupSnippet drops title-like metadata fragments', () => {
    const result = cleanupSnippet(
        'UNPSF Banner admin Tue, 11/29/2022 - 04:28 UNPSF Banner',
        { title: 'UNPSF Banner', maxLength: 200 }
    );
    assert.equal(result, '');
});

test('cleanupSourceDescription suppresses generic and duplicated source descriptions', () => {
    assert.equal(
        cleanupSourceDescription('Latest news from Example Source', { sourceTitle: 'Example Source' }),
        ''
    );
    assert.equal(
        cleanupSourceDescription('Example Source', { sourceTitle: 'Example Source' }),
        ''
    );
    assert.equal(
        cleanupSourceDescription('Independent journalism from around the world', { sourceTitle: 'Example Source' }),
        'Independent journalism from around the world'
    );
});
