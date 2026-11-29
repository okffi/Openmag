const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const axios = require('axios');
const Parser = require('rss-parser');
const { fetchFeed, readCache, writeCache } = require('./feed-cache');

const xml = `<?xml version="1.0"?>
<rss version="2.0" xmlns:sy="http://purl.org/rss/1.0/modules/syndication/">
  <channel><title>Example</title><link>https://example.test</link>
    <sy:updatePeriod>daily</sy:updatePeriod><sy:updateFrequency>2</sy:updateFrequency>
    <item><title>Article</title><link>https://example.test/article</link></item>
  </channel>
</rss>`;
const parser = new Parser({
    customFields: { feed: [['sy:updatePeriod', 'updatePeriod'], ['sy:updateFrequency', 'updateFrequency']] }
});
const baseTime = Date.parse('2026-01-01T00:00:00Z');

test('conditional requests reuse persisted feed content on 304 after the update interval', async t => {
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push(req.headers);
        res.setHeader('Date', new Date(baseTime).toUTCString());
        res.setHeader('ETag', '"version-1"');
        res.setHeader('Last-Modified', 'Wed, 31 Dec 2025 00:00:00 GMT');
        res.setHeader('Cache-Control', 'max-age=43200');
        if (req.headers['if-none-match']) {
            res.writeHead(304).end();
        } else {
            res.writeHead(200, { 'Content-Type': 'application/rss+xml' }).end(xml);
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise(resolve => server.close(resolve)));
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'openmag-cache-test-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const file = path.join(dir, 'cache', 'feeds.json');
    const url = `http://127.0.0.1:${server.address().port}/feed`;
    const entries = {};

    const first = await fetchFeed({ url, entries, parser, axios, now: baseTime });
    assert.equal(first.items[0].title, 'Article');
    assert.equal(requests[0]['user-agent'], 'Openmag/1.0 (+https://okffi.github.io/Openmag/; contact: openmag@okf.fi)');
    writeCache(file, entries);
    const restored = readCache(file);
    const cached = await fetchFeed({ url, entries: restored, parser, axios, now: baseTime + 11 * 3600000 });
    assert.equal(cached.items[0].title, 'Article');
    assert.equal(requests.length, 1);
    const revalidated = await fetchFeed({ url, entries: restored, parser, axios, now: baseTime + 12 * 3600000 });
    assert.equal(revalidated.items[0].title, 'Article');
    assert.equal(requests.length, 2);
    assert.equal(requests[1]['if-none-match'], '"version-1"');
    assert.equal(requests[1]['if-modified-since'], 'Wed, 31 Dec 2025 00:00:00 GMT');
});

test('update period delays requests when HTTP supplies no freshness lifetime', async () => {
    let calls = 0;
    const client = { get: async () => {
        calls++;
        return { status: 200, data: xml, headers: {} };
    } };
    const entries = {};
    const url = 'https://example.test/period';
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime });
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 11 * 3600000 });
    assert.equal(calls, 1);
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 12 * 3600000 });
    assert.equal(calls, 2);
});

test('no-cache revalidates and no-store never persists the response', async () => {
    let calls = 0;
    const client = { get: async () => {
        calls++;
        return { status: 200, data: xml, headers: { 'cache-control': calls === 1 ? 'no-cache' : 'no-store', etag: '"a"' } };
    } };
    const entries = {};
    const url = 'https://example.test/feed';
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime });
    assert.ok(entries[url]);
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 1000 });
    assert.equal(calls, 2);
    assert.equal(entries[url], undefined);
});

test('must-revalidate does not reuse expired content and a 304 without cache fails', async () => {
    const entries = {};
    const url = 'https://example.test/feed';
    const requests = [];
    const client = { get: async (_, options) => {
        requests.push(options);
        return { status: requests.length === 1 ? 200 : 304, data: xml,
            headers: { 'cache-control': 'max-age=0, must-revalidate', etag: '"a"' } };
    } };
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime });
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 1000 });
    assert.equal(requests.length, 2);
    assert.equal(requests[1].headers['If-None-Match'], '"a"');
    await assert.rejects(fetchFeed({ url, entries: {}, parser, axios: client, now: baseTime }), /304 without a cached feed/);
});

test('HTTP freshness expires before a longer RSS update interval', async () => {
    let calls = 0;
    const client = { get: async () => {
        calls++;
        return { status: 200, data: xml, headers: { 'cache-control': 'max-age=3600', date: new Date(baseTime).toUTCString() } };
    } };
    const entries = {};
    const url = 'https://example.test/short-ttl';
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime });
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 3600000 });
    assert.equal(calls, 2);
});

test('invalid cached XML is discarded before an unconditional request', async t => {
    const url = 'https://example.test/feed';
    const entries = { [url]: { xml: '<rss>', etag: '"old"', nextRequest: baseTime + 3600000 } };
    const warn = t.mock.method(console, 'warn', () => {});
    const client = { get: async (_, options) => {
        assert.equal(options.headers['If-None-Match'], undefined);
        return { status: 200, data: xml, headers: {} };
    } };
    const feed = await fetchFeed({ url, entries, parser, axios: client, now: baseTime });
    assert.equal(feed.items[0].title, 'Article');
    assert.equal(warn.mock.callCount(), 1);
});

test('a different URL is fetched without another feed’s validators', async () => {
    const entries = {};
    const client = { get: async (_, options) => {
        assert.equal(options.headers['If-None-Match'], undefined);
        return { status: 200, data: xml, headers: { etag: '"a"' } };
    } };
    await fetchFeed({ url: 'https://example.test/old', entries, parser, axios: client, now: baseTime });
    await fetchFeed({ url: 'https://example.test/new', entries, parser, axios: client, now: baseTime });
});

test('Expires and Age limit reuse and 304 retains omitted validators', async () => {
    let calls = 0;
    const client = { get: async (_, options) => {
        calls++;
        if (calls === 1) return {
            status: 200, data: xml,
            headers: { date: new Date(baseTime).toUTCString(), expires: new Date(baseTime + 7200000).toUTCString(), age: '3600', etag: '"v1"' }
        };
        assert.equal(options.headers['If-None-Match'], '"v1"');
        return { status: 304, data: '', headers: { 'cache-control': 'no-cache' } };
    } };
    const entries = {};
    const url = 'https://example.test/expires';
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime });
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 3599000 });
    assert.equal(calls, 1);
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 3600000 });
    await fetchFeed({ url, entries, parser, axios: client, now: baseTime + 3601000 });
    assert.equal(calls, 3);
});

test('malformed new responses and network errors are reported', async () => {
    const url = 'https://example.test/failure';
    await assert.rejects(fetchFeed({
        url, entries: {}, parser, now: baseTime,
        axios: { get: async () => ({ status: 200, headers: {}, data: '<rss>' }) }
    }));
    await assert.rejects(fetchFeed({
        url, entries: {}, parser, now: baseTime,
        axios: { get: async () => { throw new Error('network failure'); } }
    }), /network failure/);
});

test('non-feed responses report their HTTP content type and first element', async () => {
    await assert.rejects(fetchFeed({
        url: 'https://example.test/feed', entries: {}, parser, now: baseTime,
        axios: { get: async () => ({
            status: 200, headers: { 'content-type': 'text/html; charset=UTF-8' },
            data: '<!DOCTYPE html><!-- response --><html><body>Not a feed</body></html>'
        }) }
    }), /Feed not recognized as RSS 1 or 2\. \(HTTP 200, content type: text\/html, first element: html\)/);
});
