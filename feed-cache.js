const fs = require('fs');
const path = require('path');

const USER_AGENT = 'Openmag/1.0 (+https://okffi.github.io/Openmag/; contact: openmag@okf.fi)';
const PERIODS = {
    hourly: 3600000,
    daily: 86400000,
    weekly: 7 * 86400000,
    monthly: 31 * 86400000,
    yearly: 366 * 86400000
};

function readCache(file) {
    try {
        const cache = JSON.parse(fs.readFileSync(file, 'utf8'));
        if (!cache || cache.version !== 1 || !cache.entries || typeof cache.entries !== 'object' ||
            Array.isArray(cache.entries)) throw new Error('Invalid feed cache');
        return cache.entries;
    } catch (error) {
        if (error.code !== 'ENOENT') console.warn(`Feed cache unavailable: ${error.message}`);
        return {};
    }
}

function writeCache(file, entries) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const temporary = `${file}.tmp`;
    fs.writeFileSync(temporary, JSON.stringify({ version: 1, entries }));
    fs.renameSync(temporary, file);
}

function policy(headers, feed, now) {
    const directives = String(headers['cache-control'] || '').toLowerCase().split(',').map(s => s.trim());
    const has = name => directives.some(directive => directive === name || directive.startsWith(`${name}=`));
    const vary = String(headers.vary || '').split(',').map(s => s.trim());
    if (has('no-store') || has('private') || vary.includes('*')) return null;

    const sharedMaxAge = directives.map(d => d.match(/^s-maxage\s*=\s*"?(\d+)"?$/)).find(Boolean);
    const maxAge = sharedMaxAge || directives.map(d => d.match(/^max-age\s*=\s*"?(\d+)"?$/)).find(Boolean);
    const age = Math.max(0, Number(headers.age) || 0) * 1000;
    const date = Date.parse(headers.date);
    const apparentAge = Number.isFinite(date) ? Math.max(0, now - date) : 0;
    const currentAge = Math.max(age, apparentAge);
    const expires = Date.parse(headers.expires);
    const originDate = Number.isFinite(date) ? date : now;
    const lifetime = maxAge ? Number(maxAge[1]) * 1000
        : Number.isFinite(expires) ? Math.max(0, expires - originDate) : 0;
    const freshUntil = now + Math.max(0, lifetime - currentAge);
    const period = PERIODS[String(feed.updatePeriod || '').trim().toLowerCase()];
    const frequency = Number(feed.updateFrequency || 1);
    const interval = period && Number.isInteger(frequency) && frequency > 0 ? period / frequency : 0;
    const mustValidate = has('no-cache') || String(headers.pragma || '').toLowerCase().includes('no-cache');
    let nextRequest = maxAge || Number.isFinite(expires) ? freshUntil : now + interval;
    if (mustValidate) nextRequest = now;
    else if (has('must-revalidate') || sharedMaxAge) nextRequest = Math.min(nextRequest, freshUntil);
    return { nextRequest, mustValidate };
}

async function parseFeed(parser, xml) {
    try {
        return await parser.parseString(xml);
    } catch (error) {
        const cleaned = xml.replace(/&(?!(amp|lt|gt|quot|apos|#\d+|#x[a-f\d]+);)/gi, '&amp;');
        if (cleaned === xml) throw error;
        return parser.parseString(cleaned);
    }
}

async function fetchFeed({ url, entries, parser, axios, now = Date.now() }) {
    let cached = entries[url];
    let validCache = cached && typeof cached.xml === 'string' && cached.xml.length > 0;
    let cachedFeed;
    if (validCache) {
        try {
            cachedFeed = await parseFeed(parser, cached.xml);
        } catch (error) {
            console.warn(`Invalid cached feed ${url}: ${error.message}; fetching again`);
            delete entries[url];
            cached = undefined;
            validCache = false;
        }
    }
    if (validCache && !cached.mustValidate && Number.isFinite(cached.nextRequest) && now < cached.nextRequest) {
        return cachedFeed;
    }
    const headers = {
        'User-Agent': USER_AGENT,
        'Accept': 'application/rss+xml, application/atom+xml, application/xml, text/xml, */*',
        'Accept-Language': 'en-US,en;q=0.9'
    };
    if (validCache && cached.etag) headers['If-None-Match'] = cached.etag;
    if (validCache && cached.lastModified) headers['If-Modified-Since'] = cached.lastModified;
    const response = await axios.get(url, {
        headers, timeout: 15000, responseType: 'text',
        validateStatus: status => (status >= 200 && status < 300) || status === 304
    });
    if (response.status === 304 && !validCache) throw new Error('Received 304 without a cached feed');
    const xml = response.status === 304 ? cached.xml : response.data;
    if (typeof xml !== 'string' || !xml.trim()) throw new Error('Feed response is empty or not text');
    let feed = cachedFeed;
    if (response.status !== 304) {
        try {
            feed = await parseFeed(parser, xml);
        } catch (error) {
            const contentType = String(response.headers['content-type'] || '')
                .match(/^[\w.+-]+\/[\w.+-]+/)?.[0] || 'unknown';
            const root = xml.replace(/<\?[\s\S]*?\?>|<!--[\s\S]*?-->/g, '')
                .match(/<([a-zA-Z_][\w:.-]*)(?=[\s/>])/)?.[1] || 'unknown';
            throw new Error(`${error.message} (HTTP ${response.status}, content type: ${contentType}, first element: ${root})`, { cause: error });
        }
    }
    const previous = response.status === 304 ? cached.headers || {} : {};
    const received = response.headers;
    const retainedHeaders = {};
    for (const name of ['cache-control', 'expires', 'date', 'age', 'pragma', 'vary', 'etag', 'last-modified']) {
        if (received[name] !== undefined) retainedHeaders[name] = received[name];
        else if (previous[name] !== undefined && name !== 'date' && name !== 'age') retainedHeaders[name] = previous[name];
    }
    const cachePolicy = policy(retainedHeaders, feed, now);
    if (cachePolicy) {
        entries[url] = {
            xml, headers: retainedHeaders, ...cachePolicy,
            etag: retainedHeaders.etag || '', lastModified: retainedHeaders['last-modified'] || ''
        };
    } else {
        delete entries[url];
    }
    return feed;
}

module.exports = { USER_AGENT, readCache, writeCache, fetchFeed };
