const test = require('node:test');
const assert = require('node:assert/strict');
const axios = require('axios');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { processRSS } = require('./fetch_news');
const { readCache, writeCache } = require('./feed-cache');

test('manual logos override feed images without making logo requests', async t => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
        <title>Example</title><link>https://example.test/</link>
        <image><url>https://example.test/rss.png</url><title>Example</title><link>https://example.test/</link></image>
        <item><title>Article</title><link>https://example.test/article</link></item></channel></rss>`;
    t.mock.method(axios, 'get', async () => ({ status: 200, headers: {}, data: xml }));
    const head = t.mock.method(axios, 'head', async () => ({}));
    const articles = [];
    await processRSS({ rssUrl: 'https://example.test/feed', nameChecked: 'Example',
        logoUrl: 'https://example.test/preferred.png' }, articles);
    assert.equal(articles[0].sourceLogo, 'https://example.test/preferred.png');
    assert.equal(head.mock.callCount(), 0);
});

test('automatic logos and missing logos are cached and rechecked after 30 days', async t => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
        <title>Example</title><link>https://example.test/</link>
        <item><title>Article</title><link>https://example.test/article</link></item></channel></rss>`;
    t.mock.method(axios, 'get', async () => ({ status: 200, headers: {}, data: xml }));
    let fail = false;
    const head = t.mock.method(axios, 'head', async () => {
        if (fail) throw new Error('Logo service unavailable');
        return {};
    });
    const feed = { rssUrl: 'https://example.test/feed', nameChecked: 'Example' };
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmag-logo-cache-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const cacheFile = path.join(dir, 'logos.json');
    let cache = {};
    const articles = [];
    await processRSS(feed, articles, {}, cache);
    writeCache(cacheFile, cache);
    cache = readCache(cacheFile);
    await processRSS(feed, articles, {}, cache);
    assert.equal(head.mock.callCount(), 1);
    assert.equal(articles[0].sourceLogo, articles[1].sourceLogo);
    cache['example.test'].checkedAt = Date.now() - 29 * 24 * 60 * 60 * 1000;
    await processRSS(feed, articles, {}, cache);
    assert.equal(head.mock.callCount(), 1);
    cache['example.test'].checkedAt = Date.now() - 30 * 24 * 60 * 60 * 1000;
    fail = true;
    await processRSS(feed, articles, {}, cache);
    assert.equal(head.mock.callCount(), 7);
    assert.equal(articles[3].sourceLogo, articles[0].sourceLogo);
    delete cache['example.test'];
    await processRSS(feed, articles, {}, cache);
    writeCache(cacheFile, cache);
    cache = readCache(cacheFile);
    await processRSS(feed, articles, {}, cache);
    assert.equal(head.mock.callCount(), 13);
    assert.equal(articles[4].sourceLogo, null);
    cache['example.test'].checkedAt = Date.now() - 30 * 24 * 60 * 60 * 1000;
    fail = false;
    await processRSS(feed, articles, {}, cache);
    assert.equal(head.mock.callCount(), 14);
    assert.ok(articles[6].sourceLogo);
});

test('RSS article images are not replaced by later author images', async t => {
    const xml = `<?xml version="1.0"?>
        <rss version="2.0" xmlns:media="http://search.yahoo.com/mrss/">
          <channel>
            <title>Rajapinta</title><link>https://rajapinta.co</link>
            <image><url>https://rajapinta.co/logo.png</url><title>Rajapinta</title><link>https://rajapinta.co</link></image>
            <item>
              <title>Article</title><link>https://rajapinta.co/article</link>
              <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate>
              <media:thumbnail url="https://rajapinta.co/wp-content/uploads/2026/10/cassandrahymers_7209609068_2524d9c272_k.jpg" />
              <media:content url="https://rajapinta.co/wp-content/uploads/2026/10/cassandrahymers_7209609068_2524d9c272_k.jpg" medium="image"><media:title>Article image</media:title></media:content>
              <media:content url="https://2.gravatar.com/avatar/author?s=96&amp;d=identicon" medium="image" width="96"><media:title>Author</media:title></media:content>
            </item>
            <item>
              <title>Self-closing image</title><link>https://rajapinta.co/second</link>
              <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate>
              <media:thumbnail url="https://rajapinta.co/second.jpg" />
              <media:content url="https://rajapinta.co/second.jpg" medium="image" />
              <media:content url="https://2.gravatar.com/avatar/author" medium="image" />
            </item>
            <item>
              <title>Largest</title><link>https://rajapinta.co/third</link>
              <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate>
              <media:content url="https://rajapinta.co/small.jpg" width="100" />
              <media:content url="https://rajapinta.co/large.jpg" width="500" />
              <media:content url="https://rajapinta.co/equal.jpg" width="500" />
            </item>
            <item>
              <title>Thumbnail</title><link>https://rajapinta.co/fourth</link>
              <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate>
              <media:thumbnail url="https://rajapinta.co/thumbnail.jpg" />
            </item>
            <item>
              <title>Enclosure</title><link>https://rajapinta.co/fifth</link>
              <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate>
              <enclosure url="https://rajapinta.co/enclosure.jpg" type="image/jpeg" />
            </item>
          </channel>
        </rss>`;
    t.mock.method(axios, 'get', async () => ({ status: 200, headers: {}, data: xml }));
    const articles = [];
    await processRSS({
        rssUrl: 'https://rajapinta.co/feed/', nameChecked: 'Rajapinta',
        feedId: 'rss-fi', bundleId: 'root'
    }, articles);
    assert.deepEqual(articles.map(article => [article.feedId, article.bundleId]),
        Array(5).fill(['rss-fi', 'root']));
    assert.deepEqual(articles.map(article => article.enforcedImage), [
        'https://rajapinta.co/wp-content/uploads/2026/10/cassandrahymers_7209609068_2524d9c272_k.jpg',
        'https://rajapinta.co/second.jpg',
        'https://rajapinta.co/large.jpg',
        'https://rajapinta.co/thumbnail.jpg',
        'https://rajapinta.co/enclosure.jpg'
    ]);
});

test('RSS article images are extracted from lazy-loaded content images', async t => {
    const xml = `<?xml version="1.0"?>
        <rss version="2.0">
          <channel>
            <title>Nordic Culture Point</title><link>https://www.nkk.org/fi/</link>
            <item>
              <title>Lazy-loaded article image</title>
              <link>https://www.nkk.org/fi/article/</link>
              <pubDate>Fri, 06 Nov 2026 10:16:19 +0000</pubDate>
              <content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[
                <section class="images-slider">
                  <img class="img lazyload"
                    data-src="https://www.nkk.org/wp-content/uploads/article-image.jpg"
                    data-srcset="https://www.nkk.org/wp-content/uploads/article-image-360x360.jpg 360w, https://www.nkk.org/wp-content/uploads/article-image.jpg 1280w">
                </section>
              ]]></content:encoded>
            </item>
            <item>
              <title>Lazy-loaded srcset</title>
              <link>https://www.nkk.org/fi/another-article/</link>
              <pubDate>Fri, 06 Nov 2026 10:16:19 +0000</pubDate>
              <content:encoded xmlns:content="http://purl.org/rss/1.0/modules/content/"><![CDATA[
                <img data-srcset="https://www.nkk.org/wp-content/uploads/another-image.jpg 800w">
              ]]></content:encoded>
            </item>
          </channel>
        </rss>`;
    t.mock.method(axios, 'get', async () => ({ status: 200, headers: {}, data: xml }));
    t.mock.method(axios, 'head', async () => ({}));
    const articles = [];
    await processRSS({ rssUrl: 'https://www.nkk.org/fi/feed/', nameChecked: 'Nordic Culture Point' }, articles);
    assert.deepEqual(articles.map(article => article.enforcedImage), [
        'https://www.nkk.org/wp-content/uploads/article-image.jpg',
        'https://www.nkk.org/wp-content/uploads/another-image.jpg'
    ]);
});

test('WordPress emoji images are not used as article images', async t => {
    const xml = `<?xml version="1.0"?><rss version="2.0"
        xmlns:content="http://purl.org/rss/1.0/modules/content/"
        xmlns:media="http://search.yahoo.com/mrss/"><channel>
        <title>Example</title><link>https://example.test</link>
        <image><url>https://example.test/logo.png</url><title>Example</title><link>https://example.test</link></image>
        <item><title>Emoji only</title><link>https://example.test/one</link>
            <content:encoded><![CDATA[<p><img class="wp-smiley" src="https://s.w.org/images/core/emoji/17.0.2/72x72/1f5d3.png" alt="calendar"></p>]]></content:encoded></item>
        <item><title>Emoji before image</title><link>https://example.test/two</link>
            <content:encoded><![CDATA[<p><img class="emoji" src="https://example.test/emoji.png"><img src="https://example.test/photo.jpg"></p>]]></content:encoded></item>
        <item><title>Emoji picture before image</title><link>https://example.test/three</link>
            <content:encoded><![CDATA[<picture><source srcset="https://s.w.org/images/core/emoji/17.0.2/72x72/1f5d3.png"><img src="https://s.w.org/images/core/emoji/17.0.2/72x72/1f5d3.png"></picture><picture><source srcset="https://example.test/real.webp"><img src="https://example.test/real.jpg"></picture>]]></content:encoded></item>
        <item><title>Featured image</title><link>https://example.test/four</link>
            <media:content url="https://example.test/featured.jpg" medium="image"/>
            <content:encoded><![CDATA[<img class="wp-smiley" src="https://example.test/emoji.png">]]></content:encoded></item>
        </channel></rss>`;
    t.mock.method(axios, 'get', async () => ({ status: 200, headers: {}, data: xml }));
    const articles = [];
    await processRSS({ rssUrl: 'https://example.test/feed', nameChecked: 'Example' }, articles);
    assert.deepEqual(articles.map(article => article.enforcedImage), [
        null, 'https://example.test/photo.jpg', 'https://example.test/real.webp',
        'https://example.test/featured.jpg'
    ]);
});

test('a not-modified feed repopulates articles after the daily reset', async t => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
        <title>Example</title><link>https://example.test</link>
        <item><title>Article</title><link>https://example.test/article</link>
        <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate></item>
        </channel></rss>`;
    let calls = 0;
    t.mock.method(axios, 'get', async (_, options) => {
        calls++;
        if (calls === 2) {
            assert.equal(options.headers['If-None-Match'], '"v1"');
            return { status: 304, headers: {}, data: '' };
        }
        return { status: 200, headers: { etag: '"v1"', 'cache-control': 'no-cache' }, data: xml };
    });

    t.mock.method(axios, 'head', async () => ({}));
    const cache = {};
    const feed = { rssUrl: 'https://example.test/feed', nameChecked: 'Example' };
    const first = [];
    await processRSS(feed, first, cache);
    const afterReset = [];
    await processRSS(feed, afterReset, cache);
    assert.equal(first.length, 1);
    assert.equal(afterReset.length, 1);
    assert.equal(afterReset[0].link, 'https://example.test/article');
});

test('a feed with a description and article text is processed completely', async t => {
    const xml = `<?xml version="1.0"?><rss version="2.0"><channel>
        <title>Example</title><link>https://example.test</link>
        <description>Independent reporting from Example</description>
        <image><url>https://example.test/logo.png</url><title>Example</title><link>https://example.test</link></image>
        <item><title>First</title><link>https://example.test/first</link>
        <pubDate>Tue, 20 Oct 2026 06:54:30 +0000</pubDate><description>News about the first article.</description></item>
        <item><title>Second</title><link>https://example.test/second</link>
        <pubDate>Mon, 19 Oct 2026 06:54:30 +0000</pubDate><description>News about the second article.</description></item>
        <item><title>No date</title><link>https://example.test/undated</link>
        <description>News without a publication date.</description></item>
        </channel></rss>`;
    t.mock.method(axios, 'get', async () => ({ status: 200, headers: {}, data: xml }));
    const articles = [];
    await processRSS({ rssUrl: 'https://example.test/feed', nameChecked: 'Example',
        feedId: 'example', bundleId: 'example' }, articles);
    assert.deepEqual(articles.map(article => article.snippet), ['News about the first article.',
        'News about the second article.', 'News without a publication date.']);
    assert.equal(articles[2].pubDate, null);
    assert.ok(articles.every(article => article.sourceDescription === 'Independent reporting from Example'));
});
