const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const { createServer } = require('node:http');
const { mkdtemp, readFile } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { rm } = require('node:fs/promises');

const chromeCommands = ['google-chrome', 'chromium', 'chromium-browser', '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'];
const chrome = chromeCommands
    .find(command => {
        const result = spawnSync(command, ['--version'], { stdio: 'ignore' });
        return result.status === 0;
    });

test('location hierarchy has World as the parent of the top-level regions', async () => {
    const hierarchy = JSON.parse(await readFile(join(__dirname, 'location-hierarchy.json'), 'utf8'));
    assert.deepEqual(Object.keys(hierarchy).filter(name => hierarchy[name].parent === null), ['World']);
    for (const name of ['Europe', 'Middle East & Arab world', 'Americas', 'Africa', 'Asia & Australia']) {
        assert.equal(hierarchy[name].parent, 'World');
        assert.ok(hierarchy.World.children.includes(name));
    }
});

test('topics and source pages include articles outside Latest news', {
    skip: !chrome && 'Chrome or Chromium is required',
    timeout: 30000
}, async () => {
    const latest = {
        title: 'Latest item', link: 'https://example.test/latest', sourceTitle: 'Alpha',
        feedId: 'alpha', bundleId: 'alpha', sheetCategory: 'Topic', lang: 'en', scope: 'Europe',
        pubDate: '2026-02-01T00:00:00.000Z'
    };
    const older = { ...latest, title: 'Older item', link: 'https://example.test/older', pubDate: '2026-01-01T00:00:00.000Z' };
    const sameBundle = { ...latest, feedId: 'alpha-second' };
    const duplicate = { ...latest, sourceTitle: 'Beta', feedId: 'beta', bundleId: 'beta', link: `${latest.link}#section` };
    const queryOne = { ...duplicate, title: 'Query one', link: 'https://example.test/post?id=1' };
    const queryTwo = { ...duplicate, title: 'Query two', link: 'https://example.test/post?id=2' };
    const additional = [];
    const alphaItems = [latest, sameBundle, older];
    const topicTranslations = JSON.parse(await readFile(join(__dirname, 'translations.json'), 'utf8'));
    const stats = {
        __meta: {},
        'bundle:alpha': { file: 'alpha.json', name: 'Alpha', count: 3, category: 'Topic', lang: 'en', scope: 'Europe',
            variants: [{ id: 'alpha', name: 'Alpha', count: 2, category: 'Topic', lang: 'en', scope: 'Europe', original: true, websiteUrl: 'https://example.test/alpha/?section=news' },
                { id: 'alpha-second', name: 'Alpha', count: 1, category: 'Topic', lang: 'en', scope: 'Europe' }] },
        'bundle:beta': { file: 'beta.json', name: 'Beta', count: 3, category: 'Topic', lang: 'en', scope: 'Europe',
            variants: [{ id: 'beta', name: 'Beta', count: 3, category: 'Topic', lang: 'en', scope: 'Europe', original: true }] }
    };
    const html = (await readFile(join(__dirname, 'index.html'), 'utf8'))
        .replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]+>\s*/g, '')
        .replace(/<script src="https:\/\/unpkg\.com\/[^"]+"><\/script>/g, '')
        .replace('</head>', `<script>
            window.Masonry = class { reloadItems() {} layout() {} appended() {} };
            window.imagesLoaded = (_, callback) => callback();
            window.IntersectionObserver = class {
                constructor(callback) { window.__intersect = callback; }
                observe() {}
                disconnect() {}
            };
        </script></head>`);
    const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://localhost').pathname;
        if (path === '/') {
            res.setHeader('content-type', 'text/html');
            res.end(html);
        } else if (['/data.json', '/stats.json', '/sources/alpha.json', '/sources/beta.json'].includes(path)) {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(path === '/stats.json' ? stats :
                path === '/data.json' ? [latest, duplicate, queryOne, queryTwo] :
                path === '/sources/alpha.json' ? alphaItems : [duplicate, queryOne, queryTwo, ...additional]));
        } else if (path === '/translations.json') {
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify(topicTranslations));
        } else if (['/app.js', '/bookmarks.js', '/source-preferences.js', '/language-bundles.js', '/location-hierarchy.json', '/style.css', '/images/o.svg'].includes(path)) {
            res.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' :
                path.endsWith('.json') ? 'application/json' : path.endsWith('.svg') ? 'image/svg+xml' : 'text/css');
            res.end(await readFile(join(__dirname, path.slice(1))));
        } else {
            res.writeHead(404).end();
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const profile = await mkdtemp(join(tmpdir(), 'openmag-topics-test-'));
    const browser = spawn(chrome, ['--headless', '--disable-gpu', '--disable-background-networking',
        '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
    let socket;
    try {
        const waitFor = async (fn, message) => {
            for (let i = 0; i < 200; i++) {
                const value = await fn();
                if (value) return value;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw new Error(message);
        };
        const portFile = await waitFor(async () => {
            try { return await readFile(join(profile, 'DevToolsActivePort'), 'utf8'); }
            catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        }, 'Browser did not start');
        const debugPort = portFile.split('\n')[0];
        const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
        socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            socket.addEventListener('open', resolve, { once: true });
            socket.addEventListener('error', reject, { once: true });
        });
        let nextId = 0;
        const pending = new Map();
        socket.addEventListener('message', event => {
            const message = JSON.parse(event.data);
            if (!message.id || !pending.has(message.id)) return;
            const { resolve, reject } = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
        });
        function send(method, params = {}) {
            const id = ++nextId;
            return new Promise((resolve, reject) => {
                pending.set(id, { resolve, reject });
                socket.send(JSON.stringify({ id, method, params }));
            });
        }
        async function evaluate(expression) {
            const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result.value;
        }
        await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 3"), 'Latest news did not deduplicate shared articles');
        assert.equal(await evaluate("!!document.querySelector('a[href=\"https://example.test/older\"]')"), false);
        assert.equal(await evaluate("document.querySelectorAll('a[href^=\"https://example.test/latest\"]').length"), 1);
        assert.equal(await evaluate("document.querySelectorAll('a[href^=\"https://example.test/post?id=\"]').length"), 2);
        await evaluate("document.querySelector('.category-header').click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 4"), 'Topic did not load deduplicated source items');
        assert.equal(await evaluate("!!document.querySelector('a[href=\"https://example.test/older\"]')"), true);
        assert.equal(await evaluate("document.querySelectorAll('a[href^=\"https://example.test/latest\"]').length"), 1);
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:alpha\"]').click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 3"), 'Topic did not update after hiding Alpha');
        assert.equal(await evaluate("document.querySelector('.grid-item [data-preference-source]').dataset.preferenceSource"), 'bundle:beta');
        assert.equal(await evaluate("document.querySelectorAll('a[href^=\"https://example.test/latest\"]').length"), 1);
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:alpha\"]').click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 4"), 'Topic did not restore Alpha');
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:alpha\"]').closest('.source-item').click()");
        await waitFor(() => evaluate("document.querySelector('#current-view-title a.title-link') && document.querySelectorAll('.grid-item').length === 3"), 'Source page did not load all items');
        assert.equal(await evaluate("document.querySelector('#current-view-title a.title-link').href"), 'https://example.test/alpha/?section=news');
        await evaluate("resetFilters()");
        assert.equal(await evaluate("document.querySelector('#current-view-title a.title-link').href"), 'https://example.test/alpha/?section=news');
        assert.equal(await evaluate("!!document.querySelector('a[href=\"https://example.test/older\"]')"), true);
        assert.equal(await evaluate("document.querySelectorAll('a[href^=\"https://example.test/latest\"]').length"), 2);

        additional.push(...Array.from({ length: 55 }, (_, i) => ({
            ...duplicate, title: `Extra ${i}`, link: `https://example.test/extra/${i}`
        })), { ...duplicate, pubDate: '2025-01-01T00:00:00.000Z' });
        await evaluate("document.querySelector('.category-header').click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 50"), 'Topic first page did not load');
        await evaluate("window.__intersect([{ isIntersecting: true }])");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 59"), 'Topic second page did not load');
        assert.equal(await evaluate("document.querySelectorAll('a[href^=\"https://example.test/latest\"]').length"), 1);

        stats['bundle:alpha'].variants.push({ id: 'alpha-fi', name: 'Alpha Finnish', count: 1, category: 'Topic',
            lang: 'fi', scope: 'Europe', websiteUrl: 'https://example.test/suomi/' });
        alphaItems.push({ ...latest, feedId: 'alpha-fi', sourceTitle: 'Alpha Finnish', lang: 'fi', link: 'https://example.test/fi-article' });
        await evaluate("localStorage.setItem('primaryLanguage', 'en'); window.__topicReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__topicReload && document.querySelector('#source-list [data-preference-source=\"bundle:alpha\"]')"), 'Source variants did not reload');
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:alpha\"]').closest('.source-item').click()");
        await waitFor(() => evaluate("document.querySelector('#current-view-title a.title-link')?.href === 'https://example.test/alpha/?section=news'"), 'English website URL did not load');
        await evaluate(`document.querySelector('#settings-btn').click();
            document.querySelector('#settings-ui-lang-select').value = 'fi';
            document.querySelector('#settings-ui-lang-select').dispatchEvent(new Event('change'));
            document.querySelector('#settings-apply-btn').click()`);
        assert.equal(await evaluate("document.querySelector('#current-view-title a.title-link').href"), 'https://example.test/suomi/');
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:beta\"]').closest('.source-item').click()");
        await waitFor(() => evaluate("document.querySelector('#current-view-title a.title-link')?.href === 'https://example.test/'"), 'Missing website URL did not fall back to article origin');
        stats['bundle:beta'].variants[0].websiteUrl = 'javascript:alert(1)';
        await evaluate("window.__topicReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__topicReload && document.querySelector('#source-list [data-preference-source=\"bundle:beta\"]')"), 'Source metadata did not reload');
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:beta\"]').closest('.source-item').click()");
        await waitFor(() => evaluate("document.querySelector('#current-view-title a.title-link')?.href === 'https://example.test/'"), 'Invalid website URL did not fall back to article origin');

        const topics = [
            ['Data + Technology', 'data_technology'],
            ['Science + Knowledge', 'science_knowledge'],
            ['Culture + Education', 'culture_education'],
            ['Heritage + Memory', 'heritage_memory'],
            ['Creative Work + IP', 'creative_work_ip'],
            ['Digital Rights + Policy', 'digital_rights_policy'],
            ['Journalism + Perspectives', 'journalism_perspectives'],
            ['Democracy + Public Life', 'democracy_public_life'],
            ['Peace + Humanitarian Action', 'peace_humanitarian_action'],
            ['Sustainability + Futures', 'sustainability_futures'],
            ['World Affairs', 'world_affairs']
        ];
        topics.slice().reverse().forEach(([category, key]) => {
            stats[`bundle:${key}`] = { file: 'beta.json', name: key, category, lang: 'en', scope: 'Europe',
                variants: [{ id: key, name: key, count: 1, category, lang: 'en', scope: 'Europe', original: true }] };
        });
        function setTopicOrder(orderedTopics) {
            Object.keys(topicTranslations).forEach(lang => {
                const values = topicTranslations[lang];
                topicTranslations[lang] = Object.fromEntries([
                    ...Object.entries(values).filter(([key]) => !key.startsWith('cat.')),
                    ...orderedTopics.flatMap(([, key]) => [
                        [`cat.${key}`, values[`cat.${key}`] || `${lang} ${key}`],
                        [`cat.${key}_sub`, values[`cat.${key}_sub`] || `${lang} ${key} subtitle`]
                    ])
                ]);
            });
        }
        setTopicOrder(topics);
        await evaluate("localStorage.setItem('primaryLanguage', 'en'); window.__topicReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__topicReload && document.querySelectorAll('.category-header').length === 12"), 'Topics did not reload');
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.category-header > div:first-child'), el => el.textContent)"),
            [...topics.map(([, key]) => topicTranslations.en[`cat.${key}`]), 'topic']);
        for (const [index, [, key]] of topics.entries()) {
            await evaluate(`document.querySelectorAll('.category-header')[${index}].click()`);
            assert.equal(await evaluate("document.querySelector('#current-view-title').textContent"), topicTranslations.en[`cat.${key}`]);
            assert.equal(await evaluate("document.querySelector('#current-view-description').textContent"), topicTranslations.en[`cat.${key}_sub`]);
        }
        await evaluate("document.querySelectorAll('.category-header')[0].click(); document.querySelector('#uiLangFilter').value = 'fi'; document.querySelector('#uiLangFilter').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelector('#current-view-title').textContent"), topicTranslations.fi['cat.data_technology']);
        assert.equal(await evaluate("document.querySelector('#current-view-description').textContent"), topicTranslations.fi['cat.data_technology_sub']);
        await evaluate("document.querySelector('#source-list > .source-item').click()");
        await waitFor(() => evaluate(`document.querySelector('#current-view-description').textContent === ${JSON.stringify(topicTranslations.fi['ui.a_collection_of_the_latest_news_from_followed_sources'])}`), 'Latest news description did not return');
        assert.equal(await evaluate("document.querySelector('#current-view-description').textContent"), topicTranslations.fi['ui.a_collection_of_the_latest_news_from_followed_sources']);
        setTopicOrder(topics.slice().reverse());
        await evaluate("localStorage.setItem('primaryLanguage', 'fi'); window.__topicReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__topicReload && document.querySelectorAll('.category-header').length === 12"), 'Reordered topics did not reload');
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.category-header > div:first-child'), el => el.textContent)"),
            [...topics.slice().reverse().map(([, key]) => topicTranslations.fi[`cat.${key}`]), 'topic']);
        await evaluate(`window.BookmarkManager.add({ link: 'https://example.test/world', sheetCategory: 'World Affairs' });
            window.BookmarkManager.add({ link: 'https://example.test/data', sheetCategory: 'Data + Technology' });
            showBookmarksView()`);
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('.category-header'), el => el.textContent)"),
            [topicTranslations.fi['cat.world_affairs'], topicTranslations.fi['cat.data_technology']]);
        await evaluate(`for (let i = 0; i < 80; i++) {
            window.BookmarkManager.add({ link: 'https://example.test/bookmark/' + i, sheetCategory: 'World Affairs', sourceTitle: 'Source ' + i });
        }
        showBookmarksView()`);
        await waitFor(() => evaluate(`(() => {
            const menu = document.querySelector('.category-group .source-submenu');
            return menu.scrollHeight > 2000 && menu.clientHeight >= menu.scrollHeight;
        })()`), 'Long bookmark submenu was clipped');

        for (let i = 0; i < 80; i++) {
            const name = `Long source ${String(i).padStart(3, '0')}`;
            stats[`bundle:long-${i}`] = { file: 'beta.json', name, category: 'Topic', lang: 'en', scope: 'Europe',
                variants: [{ id: `long-${i}`, name, count: 1, category: 'Topic', lang: 'en', scope: 'Europe', original: true }] };
        }
        await evaluate("window.__topicReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__topicReload && document.querySelectorAll('.category-header').length === 12"), 'Long topic did not reload');
        assert.equal(await evaluate("document.querySelector('.category-group:last-child .source-submenu').clientHeight"), 0);
        await evaluate("document.querySelector('.category-group:last-child .category-header').click()");
        await waitFor(() => evaluate(`(() => {
            const menu = document.querySelector('.category-group:last-child .source-submenu');
            return menu.scrollHeight > 2000 && menu.clientHeight >= menu.scrollHeight;
        })()`), 'Long topic submenu was clipped');
        await evaluate("document.querySelector('.category-group:last-child .source-item:last-child').scrollIntoView({ block: 'center' })");
        assert.equal(await evaluate(`(() => {
            const item = document.querySelector('.category-group:last-child .source-item:last-child');
            const rect = item.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight &&
                item.contains(document.elementFromPoint(rect.left + 30, rect.top + rect.height / 2));
        })()`), true);
        await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 800, deviceScaleFactor: 1, mobile: true });
        await evaluate("toggleSidebar(); document.querySelector('.category-group:last-child .source-item:last-child').scrollIntoView({ block: 'center' })");
        await waitFor(() => evaluate(`(() => {
            const item = document.querySelector('.category-group:last-child .source-item:last-child');
            const rect = item.getBoundingClientRect();
            return rect.top >= 0 && rect.bottom <= innerHeight &&
                item.contains(document.elementFromPoint(rect.left + 30, rect.top + rect.height / 2));
        })()`), 'Last source was not reachable in the mobile sidebar');
        const point = await evaluate(`(() => {
            const rect = document.querySelector('.category-group:last-child .source-item:last-child').getBoundingClientRect();
            return { x: rect.left + 30, y: rect.top + rect.height / 2 };
        })()`);
        await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 });
        await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 });
        await waitFor(() => evaluate("document.querySelector('#current-view-title').textContent === 'Long source 079'"), 'Last source did not open');
        await evaluate("toggleSidebar(); document.querySelector('.category-group:last-child .category-header').click()");
        await waitFor(() => evaluate("document.querySelector('.category-group:last-child .source-submenu').clientHeight === 0"), 'Long topic did not close');
    } finally {
        if (socket) socket.close();
        if (browser.exitCode === null) {
            browser.kill('SIGTERM');
            await new Promise(resolve => browser.once('exit', resolve));
        }
        await rm(profile, { recursive: true, force: true });
        await new Promise(resolve => server.close(resolve));
    }
});

test('source switches filter feeds, synchronize views, and survive reload', {
    skip: !chrome && 'Chrome or Chromium is required',
    timeout: 60000
}, async () => {
    const articles = Array.from({ length: 60 }, (_, i) => ({
        title: `Article ${i}`, link: `https://example.test/${i}`, sourceTitle: i % 2 ? 'Beta' : 'Alpha',
        sheetCategory: 'Topic', lang: 'en', scope: 'Europe', pubDate: new Date(2026, 0, 60 - i).toISOString(),
        snippet: i === 0 ? 'A longer news preview' : i === 1 ? 'A short preview.' : i === 2 ? 'x'.repeat(1000) : '',
        content: i === 0 ? `<p>A longer news preview ${'with meaningful words '.repeat(40)}ending.</p>` : ''
    }));
    articles.push({
        title: 'Finnish article', link: 'https://example.test/finland', sourceTitle: 'Gamma',
        sheetCategory: 'Topic', lang: 'fi', scope: 'Finland', pubDate: '2020-01-01T00:00:00.000Z'
    });
    const stats = {
        __meta: { last_updated: '1.1.2026 klo 10.00.00' },
        Alpha: { file: 'alpha.json', count: 30, category: 'Topic', lang: 'en', scope: 'Europe' },
        Beta: { file: 'beta.json', count: 30, category: 'Topic', lang: 'en', scope: 'Europe' },
        Gamma: { file: 'gamma.json', count: 1, category: 'Topic', lang: 'fi', scope: 'Finland' }
    };
    const originalHtml = await readFile(join(__dirname, 'index.html'), 'utf8');
    const introTranslations = JSON.parse(await readFile(join(__dirname, 'translations.json'), 'utf8'));
    const html = originalHtml
        .replace(/<link href="https:\/\/fonts\.googleapis\.com[^>]+>\s*/g, '')
        .replace(/<script src="https:\/\/unpkg\.com\/[^"]+"><\/script>/g, '')
        .replace('</head>', `<script>
            window.Masonry = class { reloadItems() {} layout() {} appended() {} };
            window.imagesLoaded = (_, callback) => callback();
        </script></head>`);
    const server = createServer(async (req, res) => {
        const path = new URL(req.url, 'http://localhost').pathname;
        if (path === '/') {
            res.setHeader('content-type', 'text/html');
            res.end(html);
        } else if (path === '/data.json' || path === '/stats.json' || path.startsWith('/sources/')) {
            res.setHeader('content-type', 'application/json');
            const source = path.split('/').pop().replace('.json', '');
            const bundle = Object.entries(stats).find(([key, info]) => key.startsWith('bundle:') && info.file === `${source}.json`);
            res.end(JSON.stringify(path === '/stats.json' ? stats :
                path === '/data.json' ? articles : bundle
                    ? articles.filter(article => `bundle:${article.bundleId}` === bundle[0])
                    : articles.filter(article => article.sourceTitle.toLowerCase() === source)));
        } else if (['/app.js', '/bookmarks.js', '/source-preferences.js', '/language-bundles.js', '/translations.json', '/location-hierarchy.json', '/style.css', '/images/o.svg'].includes(path)) {
            res.setHeader('content-type', path.endsWith('.js') ? 'text/javascript' :
                path.endsWith('.json') ? 'application/json' : path.endsWith('.svg') ? 'image/svg+xml' : 'text/css');
            res.end(await readFile(join(__dirname, path.slice(1))));
        } else {
            res.writeHead(404).end();
        }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const profile = await mkdtemp(join(tmpdir(), 'openmag-browser-test-'));
    const browser = spawn(chrome, [
        '--headless', '--disable-gpu', '--disable-background-networking',
        '--remote-debugging-port=0', `--user-data-dir=${profile}`, 'about:blank'
    ], { stdio: 'ignore' });
    let socket;
    let browserExited = false;
    let serverClosed = false;
    browser.once('exit', () => { browserExited = true; });
    try {
        const waitFor = async (fn, message) => {
            for (let i = 0; i < 200; i++) {
                const value = await fn();
                if (value) return value;
                await new Promise(resolve => setTimeout(resolve, 50));
            }
            throw new Error(message);
        };
        const portFile = await waitFor(async () => {
            try { return await readFile(join(profile, 'DevToolsActivePort'), 'utf8'); }
            catch (error) { if (error.code === 'ENOENT') return null; throw error; }
        }, 'Browser did not start');
        const debugPort = portFile.split('\n')[0];
        const target = await (await fetch(`http://127.0.0.1:${debugPort}/json/new?about:blank`, { method: 'PUT' })).json();
        socket = new WebSocket(target.webSocketDebuggerUrl);
        await new Promise((resolve, reject) => {
            socket.addEventListener('open', resolve, { once: true });
            socket.addEventListener('error', reject, { once: true });
        });
        let nextId = 0;
        const pending = new Map();
        socket.addEventListener('message', event => {
            const message = JSON.parse(event.data);
            if (!message.id || !pending.has(message.id)) return;
            const { resolve, reject } = pending.get(message.id);
            pending.delete(message.id);
            if (message.error) reject(new Error(message.error.message));
            else resolve(message.result);
        });
        function send(method, params = {}) {
            const id = ++nextId;
            return new Promise((resolve, reject) => {
                pending.set(id, { resolve, reject });
                socket.send(JSON.stringify({ id, method, params }));
            });
        }
        async function evaluate(expression) {
            const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
            if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
            return result.result.value;
        }
        await send('Page.navigate', { url: `http://127.0.0.1:${server.address().port}/` });
        await waitFor(() => evaluate("document.querySelectorAll('#source-list [data-preference-source]').length === 3"), 'Application did not load');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);
        for (const width of [320, 500, 1200]) {
            await send('Emulation.setDeviceMetricsOverride', { width, height: 800, deviceScaleFactor: 1, mobile: false });
            await waitFor(() => evaluate("document.querySelector('.header-logo').complete"), 'Logo did not load');
            const headerLayout = await evaluate(`(() => {
                const header = document.querySelector('.main-header').getBoundingClientRect();
                const logo = document.querySelector('.header-logo');
                const logoRect = logo.getBoundingClientRect();
                const title = document.querySelector('.header-left h1').getBoundingClientRect();
                const settings = document.querySelector('#settings-btn').getBoundingClientRect();
                const sidebar = document.querySelector('#sidebar-toggle').getBoundingClientRect();
                return { headerHeight: header.height, logoHeight: logoRect.height, logoTop: logoRect.top,
                    headerTop: header.top, logoBottom: logoRect.bottom, headerBottom: header.bottom,
                    logoLeft: logoRect.left, logoRight: logoRect.right, titleLeft: title.left, titleRight: title.right,
                    settingsLeft: settings.left, sidebarRight: sidebar.right, loaded: logo.naturalWidth > 0 };
            })()`);
            assert.equal(headerLayout.loaded, true);
            assert.equal(headerLayout.headerHeight, 65);
            assert.equal(headerLayout.logoHeight, 64);
            assert.ok(Math.abs(headerLayout.logoTop - headerLayout.headerTop) < 1);
            assert.ok(Math.abs(headerLayout.logoBottom - headerLayout.headerBottom) <= 1);
            assert.ok(headerLayout.logoRight <= headerLayout.titleLeft && headerLayout.titleRight <= headerLayout.settingsLeft);
            if (width <= 650) assert.ok(headerLayout.sidebarRight <= headerLayout.logoLeft);
        }
        await send('Emulation.setDeviceMetricsOverride', { width: 1200, height: 800, deviceScaleFactor: 1, mobile: false });
        for (const selector of ['#settings-btn', '#intro-btn']) {
            const initial = await evaluate(`(() => {
                const button = document.querySelector('${selector}');
                const icon = button.querySelector('svg');
                const style = getComputedStyle(button);
                const rect = button.getBoundingClientRect();
                return { background: style.backgroundColor, color: style.color, width: rect.width, height: rect.height,
                    iconSize: icon.getBoundingClientRect().width, iconStroke: getComputedStyle(icon).stroke,
                    x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
            })()`);
            assert.equal(initial.background, 'rgba(0, 0, 0, 0)');
            assert.equal(initial.color, await evaluate("getComputedStyle(document.querySelector('#btn-az')).color"));
            assert.equal(initial.iconStroke, initial.color);
            assert.equal(initial.width, 40);
            assert.equal(initial.height, 40);
            assert.ok(initial.iconSize >= 28);
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: initial.x, y: initial.y });
            await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('${selector}')).backgroundColor`),
                await evaluate("getComputedStyle(document.querySelector('.sidebar-view-toggle')).backgroundColor"));
            await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: initial.x, y: initial.y, button: 'left', clickCount: 1 });
            await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('${selector}')).backgroundColor`),
                await evaluate("getComputedStyle(document.querySelector('#btn-categories')).backgroundColor"));
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('${selector}')).color`), 'rgb(255, 255, 255)');
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('${selector} svg')).stroke`), 'rgb(255, 255, 255)');
            await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: initial.x, y: initial.y, button: 'left', clickCount: 1 });
            await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('${selector}')).backgroundColor`),
                await evaluate("getComputedStyle(document.querySelector('#btn-categories')).backgroundColor"));
            assert.equal(await evaluate(`getComputedStyle(document.querySelector('${selector}')).color`), 'rgb(255, 255, 255)');
            await evaluate(`document.querySelector('${selector}').click()`);
            await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 0, y: 0 });
            await evaluate('new Promise(resolve => setTimeout(resolve, 250))');
        }
        await send('Emulation.clearDeviceMetricsOverride');

        const latestDescription = 'A collection of the latest news from followed sources. Updated 1.1.2026 klo 10.00.00';
        await evaluate("document.querySelector('#uiLangFilter').value = 'en'; document.querySelector('#uiLangFilter').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelector('#current-view-description').textContent"), latestDescription);
        assert.equal(await evaluate("document.querySelector('#settings-btn').getAttribute('aria-label')"), 'Settings');
        assert.equal(await evaluate("document.querySelector('#intro-welcome').textContent"), introTranslations.en['ui.welcome']);
        assert.equal(await evaluate("document.querySelectorAll('#intro-content p').length"), 2);
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#intro-content p'), p => p.textContent)"),
            introTranslations.en['ui.openmag_intro'].split('\n\n'));
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#intro-content a'), a => a.getAttribute('href'))"),
            ['https://okf.fi/openmag-add', 'mailto:openmag@okf.fi']);
        await evaluate("document.querySelector('#intro-btn').click()");
        assert.equal(await evaluate("document.querySelector('#intro-btn').getAttribute('aria-expanded')"), 'true');
        assert.equal(await evaluate("document.querySelector('#intro-panel').classList.contains('open')"), true);
        await evaluate("document.querySelector('#settings-btn').click()");
        assert.equal(await evaluate("document.querySelector('#intro-btn').getAttribute('aria-expanded')"), 'false');
        assert.equal(await evaluate("document.querySelector('#settings-btn').getAttribute('aria-expanded')"), 'true');
        await evaluate("document.querySelector('#intro-btn').click()");
        assert.equal(await evaluate("document.querySelector('#settings-btn').getAttribute('aria-expanded')"), 'false');
        await evaluate("document.querySelector('#intro-content').click()");
        assert.equal(await evaluate("document.querySelector('#intro-panel').classList.contains('open')"), true);
        await evaluate("document.querySelector('h1').click()");
        assert.equal(await evaluate("document.querySelector('#intro-panel').classList.contains('open')"), false);
        await evaluate("document.querySelector('#intro-btn').click(); document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))");
        assert.equal(await evaluate("document.querySelector('#intro-btn').getAttribute('aria-expanded')"), 'false');
        await evaluate("document.querySelector('#intro-btn').click(); document.querySelector('#intro-close-btn').click()");
        assert.equal(await evaluate("document.querySelector('#intro-panel').classList.contains('open')"), false);
        await evaluate("document.querySelector('#uiLangFilter').value = 'fi'; document.querySelector('#uiLangFilter').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelector('#intro-welcome').textContent"), introTranslations.fi['ui.welcome']);
        assert.equal(await evaluate("document.querySelectorAll('#intro-content p').length"), 2);
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#intro-content p'), p => p.textContent)"),
            introTranslations.fi['ui.openmag_intro'].split('\n\n'));
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#intro-content a'), a => a.getAttribute('href'))"),
            ['https://okf.fi/openmag-add', 'mailto:openmag@okf.fi']);
        await evaluate("document.querySelector('#uiLangFilter').value = 'en'; document.querySelector('#uiLangFilter').dispatchEvent(new Event('change'))");
        await send('Emulation.setDeviceMetricsOverride', { width: 320, height: 380, deviceScaleFactor: 1, mobile: false });
        await evaluate("document.querySelector('#intro-btn').click()");
        await evaluate('new Promise(resolve => setTimeout(resolve, 400))');
        const introLayout = await evaluate(`(() => {
            const title = document.querySelector('h1').getBoundingClientRect();
            const settings = document.querySelector('#settings-btn').getBoundingClientRect();
            const intro = document.querySelector('#intro-btn').getBoundingClientRect();
            const panel = document.querySelector('#intro-panel');
            const rect = panel.getBoundingClientRect();
            return { titleRight: title.right, settingsLeft: settings.left, settingsRight: settings.right,
                introLeft: intro.left, introRight: intro.right, panelLeft: rect.left, panelRight: rect.right,
                scrollable: panel.scrollHeight > panel.clientHeight, hidden: panel.hidden, open: panel.classList.contains('open'),
                height: rect.height, scrollHeight: panel.scrollHeight, clientHeight: panel.clientHeight,
                display: getComputedStyle(panel).display, parentDisplay: getComputedStyle(panel.parentElement).display };
        })()`);
        assert.ok(introLayout.titleRight <= introLayout.settingsLeft);
        assert.ok(introLayout.settingsRight <= introLayout.introLeft);
        assert.ok(introLayout.introRight <= 320);
        assert.ok(introLayout.panelLeft >= 0 && introLayout.panelRight <= 320);
        assert.equal(introLayout.scrollable, true, JSON.stringify(introLayout));
        await evaluate("document.querySelector('#intro-close-btn').click()");
        await send('Emulation.clearDeviceMetricsOverride');
        await evaluate("document.querySelector('#source-list > .source-item').click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item').length === 50"), 'Latest news did not reload');
        assert.equal(await evaluate("document.querySelector('#current-view-description').textContent"), latestDescription);

        await evaluate("document.querySelector('#settings-btn').click()");
        for (const viewportWidth of [1200, 800, 500]) {
            await send('Emulation.setDeviceMetricsOverride', { width: viewportWidth, height: 800, deviceScaleFactor: 1, mobile: false });
            const layout = await evaluate(`(() => {
                const ui = document.querySelector('#settings-ui-lang-select').getBoundingClientRect();
                const content = document.querySelector('#content-language-list').getBoundingClientRect();
                const boxes = Array.from(document.querySelectorAll('.content-language-item')).map(e => e.getBoundingClientRect());
                const tree = document.querySelector('#location-tree').getBoundingClientRect();
                const body = document.querySelector('.settings-panel-body').getBoundingClientRect();
                return {
                    uiLeft: ui.left, uiBottom: ui.bottom, contentLeft: content.left, contentTop: content.top,
                    columns: new Set(boxes.map(b => Math.round(b.left))).size,
                    treeFills: tree.height > 200 && body.bottom - tree.bottom < 120
                };
            })()`);
            assert.equal(layout.columns, 2);
            assert.equal(layout.treeFills, true);
            assert.equal(await evaluate("document.querySelector('#settings-locations-title').textContent"), 'LOCATIONS');
            assert.equal(layout.uiLeft, layout.contentLeft);
            assert.ok(layout.uiBottom < layout.contentTop);
        }
        await evaluate("document.querySelector('#settings-close-btn').click()");
        await send('Emulation.clearDeviceMetricsOverride');

        const previewLengths = [];
        for (const viewportWidth of [1600, 500, 1600]) {
            await send('Emulation.setDeviceMetricsOverride', { width: viewportWidth, height: 800, deviceScaleFactor: 1, mobile: false });
            await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))');
            const previews = await evaluate(`(() => Array.from(document.querySelectorAll('.grid-item')).slice(0, 3).map(card => {
                const preview = card.querySelector('.article-preview');
                return {
                    text: preview.textContent,
                    original: preview.dataset.previewText,
                    height: preview.getBoundingClientRect().height,
                    lineHeight: parseFloat(getComputedStyle(preview).lineHeight)
                };
            }))()`);
            assert.ok(previews[0].text.endsWith('…'));
            const prefix = previews[0].text.slice(0, -1);
            assert.ok(previews[0].original.startsWith(prefix));
            assert.match(previews[0].original.slice(prefix.length), /^\s/);
            assert.ok(previews[0].height <= previews[0].lineHeight * 5 + 0.5);
            assert.equal(Math.round(previews[0].height / previews[0].lineHeight), 5);
            assert.equal(previews[1].text, 'A short preview.');
            assert.equal(previews[2].text, '…');
            previewLengths.push(previews[0].text.length);
        }
        assert.ok(previewLengths[0] > previewLengths[1]);
        assert.equal(previewLengths[2], previewLengths[0]);

        for (const viewportWidth of [500, 1000]) {
            await send('Emulation.setDeviceMetricsOverride', { width: viewportWidth, height: 800, deviceScaleFactor: 1, mobile: false });
            for (const [cardWidth, direction] of [[299, 'column'], [300, 'row'], [301, 'row']]) {
                const layout = await evaluate(`(() => {
                    const card = document.querySelector('.grid-item');
                    card.style.width = '${cardWidth}px';
                    const meta = card.querySelector('.meta-info');
                    return {
                        width: card.getBoundingClientRect().width,
                        direction: getComputedStyle(meta).flexDirection,
                        sourceOrder: getComputedStyle(meta.querySelector('.source-trigger')).order,
                        detailsOrder: getComputedStyle(meta.querySelector('.meta-info-right-block')).order
                    };
                })()`);
                assert.equal(layout.width, cardWidth);
                assert.equal(layout.direction, direction);
                assert.equal(layout.sourceOrder, direction === 'column' ? '2' : '0');
                assert.equal(layout.detailsOrder, direction === 'column' ? '1' : '0');
            }
        }
        await evaluate("document.querySelector('.grid-item').style.width = ''");
        await send('Emulation.clearDeviceMetricsOverride');

        await evaluate("document.querySelector('.grid-item [data-preference-source=\"Alpha\"]').click()");
        assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('openmag_disabled_sources'))"), ['Alpha']);
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"Alpha\"]').length"), 0);
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-source=\"Alpha\"]').getAttribute('data-visible')"), 'false');
        assert.equal(await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').getAttribute('data-visible')"), 'mixed');

        await evaluate("document.querySelector('#source-list [data-preference-source=\"Alpha\"]').closest('.source-item').click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"Alpha\"]').length === 30"), 'Source preview did not load Alpha cards');
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'false');
        await evaluate("document.querySelector('#title-visibility-toggle').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'true');
        assert.equal(await evaluate("document.querySelector('.grid-item [data-preference-source]').getAttribute('data-visible')"), 'true');
        await evaluate("document.querySelector('.bookmark-btn').click(); document.querySelector('#title-visibility-toggle').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'false');
        await evaluate("showBookmarksView()");
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"Alpha\"]').length"), 1);
        assert.equal(await evaluate("document.querySelector('.grid-item [data-preference-source]').getAttribute('data-visible')"), 'false');

        await evaluate("window.__testMarker = Math.random()");
        await send('Page.reload');
        await waitFor(() => evaluate("typeof window.__testMarker === 'undefined' && document.readyState === 'complete' && document.querySelectorAll('#source-list [data-preference-source]').length === 3"), 'Reload did not finish');
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-source=\"Alpha\"]').getAttribute('data-visible')"), 'false');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"Alpha\"]').length"), 0);
        await evaluate("document.querySelector('#settings-btn').click(); document.querySelectorAll('.content-language-checkbox').forEach(cb => { cb.checked = cb.value === 'en'; }); document.querySelector('#settings-apply-btn').click()");
        await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').click()");
        assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('openmag_disabled_sources'))"), []);
        await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').click()");
        assert.deepEqual((await evaluate("JSON.parse(localStorage.getItem('openmag_disabled_sources'))")).sort(), ['Alpha', 'Beta', 'Gamma']);
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 0);
        await evaluate("document.querySelector('#uiLangFilter').value = 'en'; document.querySelector('#uiLangFilter').dispatchEvent(new Event('change'))");
        await waitFor(() => evaluate("document.querySelector('#scroll-sentinel').textContent === 'No articles from enabled sources. Enable sources in the sidebar to see their articles.'"), 'Translation did not load');
        assert.equal(await evaluate("document.querySelector('#scroll-sentinel').textContent"), 'No articles from enabled sources. Enable sources in the sidebar to see their articles.');
        await evaluate("document.querySelector('#source-list [data-preference-source=\"Alpha\"]').click()");
        assert.equal(await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').getAttribute('data-visible')"), 'mixed');
        await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').click()");
        assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('openmag_disabled_sources'))"), []);
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);

        await evaluate("document.querySelector('#settings-btn').click(); document.querySelector('#settings-reset-btn').click()");
        assert.equal(await evaluate("localStorage.getItem('selectedLanguages')"), null);
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#location-tree > .location-item'), item => item.dataset.location)"), ['World']);
        assert.equal(await evaluate("document.querySelector('.location-item[data-location=\"Europe\"]').closest('.location-children').dataset.parent"), 'loc-world');
        await evaluate("document.querySelector('#settings-btn').click(); document.querySelector('.location-checkbox[value=\"World\"]').click(); document.querySelector('.location-checkbox[value=\"Finland\"]').click()");
        assert.equal(await evaluate("document.querySelectorAll('.location-checkbox:checked').length"), 1);
        assert.equal(await evaluate("document.querySelectorAll('.location-checkbox[value=\"Poland\"]').length"), 1);
        await evaluate("document.querySelector('.location-expand[data-parent=\"loc-europe\"]').click()");
        assert.equal(await evaluate("document.querySelector('.location-expand[data-parent=\"loc-europe\"]').getAttribute('aria-expanded')"), 'false');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);
        await evaluate("document.querySelector('#settings-ui-lang-select').value = 'fi'; document.querySelector('#settings-ui-lang-select').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelector('.location-checkbox[value=\"Finland\"]').checked"), true);
        assert.equal(await evaluate("document.querySelector('.location-expand[data-parent=\"loc-europe\"]').getAttribute('aria-expanded')"), 'false');
        await evaluate("document.querySelector('#settings-apply-btn').click()");
        assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('selectedLocations'))"), ['Finland']);
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 1);
        assert.equal(await evaluate("document.querySelector('.grid-item [data-preference-source]').dataset.preferenceSource"), 'Gamma');
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#source-list [data-preference-source]'), e => e.dataset.preferenceSource)"), ['Gamma']);
        await evaluate("document.querySelector('#btn-az').click()");
        assert.deepEqual(await evaluate("Array.from(document.querySelectorAll('#source-list [data-preference-source]'), e => e.dataset.preferenceSource)"), ['Gamma']);

        await evaluate("window.__locationReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__locationReload && document.querySelectorAll('#source-list [data-preference-source]').length === 1"), 'Location selection did not restore');
        assert.equal(await evaluate("document.querySelector('.grid-item [data-preference-source]').dataset.preferenceSource"), 'Gamma');
        await evaluate("document.querySelector('#settings-btn').click()");
        assert.equal(await evaluate("document.querySelector('.location-checkbox[value=\"Finland\"]').checked"), true);
        await evaluate("document.querySelector('.location-checkbox[value=\"Europe\"]').click(); document.querySelector('.location-checkbox[value=\"Finland\"]').click()");
        assert.equal(await evaluate("document.querySelector('.location-checkbox[value=\"Europe\"]').checked"), true);
        await evaluate("document.querySelector('#settings-apply-btn').click()");
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);
        assert.equal(await evaluate("JSON.parse(localStorage.getItem('selectedLocations')).includes('Europe')"), true);
        assert.equal(await evaluate("JSON.parse(localStorage.getItem('selectedLocations')).includes('Finland')"), false);
        assert.deepEqual((await evaluate("Array.from(document.querySelectorAll('#source-list [data-preference-source]'), e => e.dataset.preferenceSource)")).sort(), ['Alpha', 'Beta']);

        await evaluate("document.querySelector('#settings-btn').click(); document.querySelector('.location-checkbox[value=\"Europe\"]').click(); document.querySelector('#settings-close-btn').click()");
        await evaluate("document.querySelector('#settings-btn').click()");
        assert.equal(await evaluate("document.querySelector('.location-checkbox[value=\"Europe\"]').checked"), true);
        await evaluate("document.querySelector('#settings-reset-btn').click()");
        assert.equal(await evaluate("localStorage.getItem('selectedLocations')"), null);
        assert.equal(await evaluate("document.querySelectorAll('#source-list [data-preference-source]').length"), 3);
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);

        await evaluate("document.querySelector('#settings-btn').click(); document.querySelector('#settings-ui-lang-select').value = 'en'; document.querySelector('#settings-ui-lang-select').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("document.querySelector('#settings-content-lang-title').textContent"), 'CONTENT LANGUAGES');
        assert.equal(await evaluate("document.querySelectorAll('.content-language-checkbox').length"), 10);
        assert.equal(await evaluate("Array.from(document.querySelectorAll('.content-language-checkbox')).every(cb => cb.checked)"), true);
        assert.equal(await evaluate("document.querySelector('.content-language-checkbox[value=\"en\"]').disabled"), true);
        await evaluate("document.querySelector('.content-language-checkbox[value=\"en\"]').click()");
        assert.equal(await evaluate("document.querySelector('.content-language-checkbox[value=\"en\"]').checked"), true);

        await evaluate("document.querySelectorAll('.content-language-checkbox').forEach(cb => { cb.checked = cb.value === 'en'; }); document.querySelector('#settings-apply-btn').click()");
        assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('selectedLanguages'))"), ['en']);
        assert.equal(await evaluate("document.querySelectorAll('#source-list [data-preference-source]').length"), 2);

        await evaluate("window.__languageReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__languageReload && document.querySelectorAll('#source-list [data-preference-source]').length === 2"), 'Language selection did not restore');
        await evaluate("document.querySelector('#settings-btn').click()");
        assert.equal(await evaluate("document.querySelector('.content-language-checkbox[value=\"fi\"]').checked"), false);

        await evaluate("document.querySelector('#settings-ui-lang-select').value = 'fi'; document.querySelector('#settings-ui-lang-select').dispatchEvent(new Event('change'))");
        assert.equal(await evaluate("localStorage.getItem('primaryLanguage')"), 'fi');
        assert.equal(await evaluate("document.querySelector('#settings-content-lang-title').textContent"), 'SISÄLLÖN KIELET');
        assert.equal(await evaluate("(() => { const fi = document.querySelector('.content-language-checkbox[value=\"fi\"]'); const en = document.querySelector('.content-language-checkbox[value=\"en\"]'); return fi.checked && fi.disabled && en.checked && !en.disabled; })()"), true);
        await evaluate("document.querySelector('#settings-apply-btn').click()");
        assert.deepEqual(await evaluate("JSON.parse(localStorage.getItem('selectedLanguages'))"), ['en', 'fi']);
        assert.equal(await evaluate("document.querySelectorAll('#source-list [data-preference-source]').length"), 3);

        await evaluate("document.querySelector('#settings-btn').click(); document.querySelector('.location-checkbox[value=\"World\"]').click(); document.querySelector('.location-checkbox[value=\"World\"]').click(); document.querySelector('.location-checkbox[value=\"World\"]').click()");
        assert.equal(await evaluate("document.querySelectorAll('.location-checkbox:checked').length"), 0);
        await evaluate("document.querySelector('#settings-apply-btn').click()");
        assert.equal(await evaluate("localStorage.getItem('selectedLocations')"), null);
        assert.equal(await evaluate("document.querySelectorAll('.location-checkbox:checked').length === document.querySelectorAll('.location-checkbox').length"), true);
        assert.equal(await evaluate("document.querySelectorAll('#source-list [data-preference-source]').length"), 3);

        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').hidden"), false);
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'true');
        await evaluate("document.querySelector('#title-visibility-toggle').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'false');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 0);
        await evaluate("document.querySelector('#source-list [data-preference-source=\"Alpha\"]').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'mixed');
        await evaluate("document.querySelector('#title-visibility-toggle').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'true');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);

        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-all]').getAttribute('data-visible')"), 'true');
        await evaluate("document.querySelector('#source-list [data-preference-all]').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').getAttribute('data-visible')"), 'false');
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-all]').getAttribute('data-visible')"), 'false');
        await evaluate("document.querySelector('#source-list [data-preference-all]').click()");
        assert.equal(await evaluate("document.querySelectorAll('.grid-item').length"), 50);

        await evaluate("document.querySelector('.category-header').click()");
        assert.equal(await evaluate("document.querySelector('#title-visibility-toggle').hidden"), false);
        await evaluate("document.querySelector('#title-visibility-toggle').click()");
        assert.equal(await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').getAttribute('data-visible')"), 'false');
        await evaluate("document.querySelector('#title-visibility-toggle').click()");
        assert.equal(await evaluate("document.querySelector('[data-preference-topic=\"Topic\"]').getAttribute('data-visible')"), 'true');

        const bundleArticles = [
            { feedId: 'original', bundleId: 'original', sourceTitle: 'Original', lang: 'fi', title: 'Finnish one' },
            { feedId: 'fi-second', bundleId: 'original', sourceTitle: 'Original', lang: 'fi', title: 'Finnish two' },
            { feedId: 'en', bundleId: 'original', sourceTitle: 'English version', lang: 'en', title: 'English version' }
        ].map((article, i) => ({
            ...article, link: `https://example.test/bundle-${i}`, sheetCategory: 'Topic',
            scope: 'Europe', pubDate: '2026-04-01T00:00:00.000Z'
        }));
        articles.push(...bundleArticles);
        stats['bundle:original'] = {
            file: 'bundle-original.json', category: 'Topic', lang: 'fi', scope: 'Europe',
            variants: [
                { id: 'original', name: 'Original', lang: 'fi', scope: 'Europe', category: 'Topic', original: true, count: 1 },
                { id: 'fi-second', name: 'Original', lang: 'fi', scope: 'Europe', category: 'Topic', count: 1 },
                { id: 'en', name: 'English version', lang: 'en', scope: 'Europe', category: 'Topic', count: 1 }
            ]
        };
        await evaluate(`localStorage.setItem('primaryLanguage', 'fi');
            localStorage.removeItem('selectedLanguages');
            localStorage.setItem('openmag_disabled_sources', JSON.stringify(['English version']));
            window.__bundleReload = true`);
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__bundleReload && document.querySelector('[data-preference-source=\"bundle:original\"]')"), 'Bundle did not load');
        assert.equal(await evaluate("document.querySelectorAll('#source-list [data-preference-source=\"bundle:original\"]').length"), 1);
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:original\"]').getAttribute('data-visible')"), 'false');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"bundle:original\"]').length"), 0);
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:original\"]').click()");
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"bundle:original\"]').length"), 2);
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:original\"]').parentElement.textContent.trim()"), 'Original');
        await evaluate(`document.querySelector('#settings-btn').click();
            document.querySelector('#settings-ui-lang-select').value = 'en';
            document.querySelector('#settings-ui-lang-select').dispatchEvent(new Event('change'));
            document.querySelector('#settings-apply-btn').click()`);
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"bundle:original\"]').length"), 1);
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:original\"]').parentElement.textContent.trim()"), 'English version');
        await evaluate("window.__bundleReload = true");
        await send('Page.reload');
        await waitFor(() => evaluate("!window.__bundleReload && document.querySelector('#source-list [data-preference-source=\"bundle:original\"]')"), 'Bundle did not restore');
        assert.equal(await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:original\"]').getAttribute('data-visible')"), 'true');
        await evaluate("document.querySelector('#source-list [data-preference-source=\"bundle:original\"]').parentElement.click()");
        await waitFor(() => evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"bundle:original\"]').length === 1"), 'Bundle page did not open');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"bundle:original\"]').length"), 1);
        await evaluate(`document.querySelector('#settings-btn').click();
            document.querySelector('#settings-ui-lang-select').value = 'fi';
            document.querySelector('#settings-ui-lang-select').dispatchEvent(new Event('change'));
            document.querySelector('#settings-apply-btn').click()`);
        assert.equal(await evaluate("document.querySelector('#current-view-title').textContent"), 'Original');
        assert.equal(await evaluate("document.querySelectorAll('.grid-item [data-preference-source=\"bundle:original\"]').length"), 2);
    } finally {
        if (socket) {
            try { socket.close(); } catch (e) { }
        }
        if (!browserExited) {
            browser.kill('SIGTERM');
            try {
                await Promise.race([
                    new Promise(resolve => browser.once('exit', resolve)),
                    new Promise((_, reject) => setTimeout(() => reject(new Error('Browser kill timeout')), 5000))
                ]);
            } catch (e) {
                console.error('Browser did not exit after SIGTERM');
            }
        }
        try { await rm(profile, { recursive: true, force: true }); } catch (e) { }
        if (!serverClosed) {
            await new Promise(resolve => server.close(() => { serverClosed = true; resolve(); }));
        }
    }
});
