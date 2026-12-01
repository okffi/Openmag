const axios = require('axios');
const fs = require('fs');
const path = require('path');
const Parser = require('rss-parser');
const { parse: parseCsv } = require('csv-parse/sync');
const cheerio = require('cheerio');
const https = require('https');
const http = require('http');
const { USER_AGENT, readCache, writeCache, fetchFeed } = require('./feed-cache');
const httpsAgent = new https.Agent({ rejectUnauthorized: false });
const httpAgent = new http.Agent();
const CONTENT_HTML_LIMIT = 1200;
const SNIPPET_TEXT_LIMIT = 200;
const CONTENT_BLOCK_SELECTOR = 'p, li, blockquote, pre';
const LOGO_CACHE_INTERVAL = 30 * 24 * 60 * 60 * 1000;

function normalizeContent(text) {
    if (!text) return text;
    // Decode common HTML entities for non-breaking spaces
    text = text.replace(/&nbsp;/gi, ' ');
    text = text.replace(/&#160;/g, ' ');
    text = text.replace(/&amp;/gi, '&');
    text = text.replace(/&quot;/gi, '"');
    text = text.replace(/&#39;/g, "'");
    text = text.replace(/&lt;/gi, '<');
    text = text.replace(/&gt;/gi, '>');
    // Remove invisible/zero-width Unicode characters and directional marks
    text = text.replace(/[\u200B-\u200D\uFEFF\u2060\u061C\u200E\u200F\u180E]/g, '');
    // Normalize non-breaking spaces to regular spaces
    text = text.replace(/\u00A0/g, ' ');
    text = text.replace(/\r\n/g, '\n');
    text = text.replace(/[ \t]+\n/g, '\n');
    text = text.replace(/\n{3,}/g, '\n\n');
    // Collapse multiple consecutive spaces to a single space
    text = text.replace(/ {2,}/g, ' ');
    return text.trim();
}

function escapeHtml(text) {
    if (!text) return "";
    return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

function truncateTextAtBoundary(text, maxLength) {
    const normalized = normalizeContent(text);
    if (!normalized || normalized.length <= maxLength) return normalized;

    const truncated = normalized.substring(0, maxLength + 1);
    const boundary = truncated.lastIndexOf(' ');

    if (boundary > Math.floor(maxLength * 0.6)) {
        return truncated.substring(0, boundary).trim();
    }

    return normalized.substring(0, maxLength).trim();
}

function escapeRegExp(text) {
    return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function stripMarkupToText(text) {
    if (!text) return "";
    return normalizeContent(String(text)
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|li|blockquote|pre|div|section|article|h[1-6])>/gi, '\n\n')
        .replace(/<[^>]*>/g, ' '));
}

function isEmojiImage(image) {
    return image.hasClass('wp-smiley') || image.hasClass('emoji') ||
        ['src', 'data-src', 'data-lazy-src', 'srcset', 'data-srcset'].some(attribute =>
            /^(?:https?:)?\/\/s\.w\.org\/images\/core\/emoji\//i.test((image.attr(attribute) || '').trim())
        );
}

function comparableText(text) {
    return stripMarkupToText(text)
        .toLowerCase()
        .normalize('NFKD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[^a-z0-9]+/g, '');
}

function generateErrorReport(failedFeeds, allFeeds = []) {
    const timestamp = new Date().toISOString();
    const lines = [];
    
    lines.push('# Openmag Feed Error Report');
    lines.push(`**Generated:** ${timestamp}`);
    lines.push('**Purpose:** Track feed issues for manual deletion/updates');
    lines.push('');
    
    // Parse failed feeds
    const errorsByType = {};
    failedFeeds.forEach(error => {
        // Extract error type from message like "RSS: Name: Error message"
        const match = error.match(/^([^:]+):\s*([^:]+):\s*(.+)$/);
        if (match) {
            const [, type, name, message] = match;
            if (!errorsByType[type]) errorsByType[type] = {};
            if (!errorsByType[type][name]) errorsByType[type][name] = [];
            errorsByType[type][name].push(message);
        }
    });
    
    // Summary
    lines.push('## Summary');
    lines.push(`- **Total errors reported:** ${failedFeeds.length}`);
    lines.push(`- **Fetch timestamp:** ${timestamp}`);
    lines.push('');
    
    // By error type
    if (Object.keys(errorsByType).length > 0) {
        lines.push('## Errors by Type');
        lines.push('');
        Object.keys(errorsByType).forEach(type => {
            lines.push(`### ${type}`);
            lines.push('');
            const sources = errorsByType[type];
            Object.keys(sources).forEach(name => {
                const messages = sources[name];
                lines.push(`- **${name}**`);
                messages.forEach(msg => {
                    // Format error message
                    const cleanMsg = msg
                        .replace(/Status code (\d+)/, '→ HTTP $1')
                        .replace(/unable to verify the first certificate/, '→ SSL Certificate error')
                        .substring(0, 100);
                    lines.push(`  - ${cleanMsg}`);
                });
            });
            lines.push('');
        });
    }
    
    // Categorized errors
    if (errorsByType.RSS) {
        const errors = errorsByType.RSS;
        const forbidden = Object.entries(errors).filter(([_, msgs]) => msgs.some(m => m.includes('403')));
        const redirect = Object.entries(errors).filter(([_, msgs]) => msgs.some(m => m.includes('301') || m.includes('301')));
        const malformed = Object.entries(errors).filter(([_, msgs]) => msgs.some(m => /Non-whitespace|Unencoded|Invalid character|</.test(m)));
        const ssl = Object.entries(errors).filter(([_, msgs]) => msgs.some(m => m.includes('certificate')));
        
        if (forbidden.length > 0) {
            lines.push('## 🔴 Access Denied (403, 404, 410)');
            lines.push('**Action:** Delete source');
            lines.push('');
            forbidden.forEach(([name, _]) => lines.push(`- ${name}`));
            lines.push('');
        }
        
        if (malformed.length > 0) {
            lines.push('## ⚠️ Malformed Feed');
            lines.push('**Action:** Check feed format or content encoding');
            lines.push('');
            malformed.forEach(([name, msgs]) => lines.push(`- ${name}: ${msgs[0].substring(0, 60)}...`));
            lines.push('');
        }
        
        if (ssl.length > 0) {
            lines.push('## 🔒 SSL Certificate Issues');
            lines.push('**Action:** May resolve automatically; monitor');
            lines.push('');
            ssl.forEach(([name, _]) => lines.push(`- ${name}`));
            lines.push('');
        }
    }
    
    lines.push('---');
    lines.push('*Report auto-generated by fetch_news.js*');
    
    return lines.join('\n');
}


function isCallToActionOnly(text) {
    return /^(?:read|lue)\b.{0,50}$/i.test(text);
}

function stripKnownBoilerplate(text, title = "") {
    let cleaned = stripMarkupToText(text);
    const normalizedTitle = stripMarkupToText(title);

    cleaned = cleaned.replace(/\bThe post .+? appeared first on .+?(?=(?:[.!?](?:\s|$))|$)/gi, ' ');
    cleaned = cleaned.replace(/\b(?:admin|editor|staff)\b[^.!?\n]*\b(?:mon|tue|wed|thu|fri|sat|sun)\b[^.!?\n]*/gi, ' ');

    if (normalizedTitle) {
        const titlePrefix = new RegExp(`^${escapeRegExp(normalizedTitle)}(?:\\s*[|:–—-]\\s*|\\s+)`, 'i');
        cleaned = cleaned.replace(titlePrefix, '');
    }

    return normalizeContent(cleaned);
}

function isMetadataOnly(text) {
    if (!text) return true;
    const normalized = normalizeContent(text);

    return /^the post .+ appeared first on .+\.?$/i.test(normalized)
        || /^(?:admin|editor|staff|kirjoittanut|posted by|by)\b.*(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\b(?:mon|tue|wed|thu|fri|sat|sun)\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b)/i.test(normalized)
        || /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?:\s+(?:klo|at)\s+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?)?$/i.test(normalized);
}

function isTitleLike(text, title = "") {
    const candidateComparable = comparableText(text);
    return Boolean(candidateComparable && title && candidateComparable === comparableText(title));
}

function cleanupSnippet(text, { title = "", maxLength = SNIPPET_TEXT_LIMIT } = {}) {
    const normalized = stripMarkupToText(text);
    if (!normalized) return "";

    const cleaned = normalized
        .split(/\n{2,}/)
        .map(segment => stripKnownBoilerplate(segment, title))
        .filter(segment => comparableText(segment) && !isCallToActionOnly(segment) && !isMetadataOnly(segment) && !isTitleLike(segment, title));

    const joined = normalizeContent(cleaned.join('\n\n'));
    if (!joined || isTitleLike(joined, title) || isMetadataOnly(joined)) return "";

    return truncateTextAtBoundary(joined, maxLength);
}

function isGenericSourceDescription(text, sourceTitle = "") {
    if (!text) return true;
    const normalized = stripMarkupToText(text);

    return comparableText(normalized) === comparableText(sourceTitle)
        || /^(?:latest|recent)\s+(?:news|updates|posts|articles|stories|press releases?)(?:\s+from\s+.+)?$/i.test(normalized)
        || /^(?:news|updates|posts|articles|stories|press releases?|blog|blogi|homepage|home)$/i.test(normalized)
        || /^uusimmat\s+(?:uutiset|tiedotteet|artikkelit)$/i.test(normalized)
        || /^tiedotteiden\s+tehokas\s+julkaisukanava$/i.test(normalized);
}

function cleanupSourceDescription(text, { sourceTitle = "" } = {}) {
    const cleaned = stripKnownBoilerplate(text);
    if (!cleaned || isMetadataOnly(cleaned) || isGenericSourceDescription(cleaned, sourceTitle)) return "";
    return cleaned;
}

function extractContentBlocks($c) {
    return $c(CONTENT_BLOCK_SELECTOR)
        .map((_, el) => {
            const text = normalizeContent($c(el).text().replace(/\s+/g, ' '));
            if (!text) return null;
            return {
                html: $c.html(el) || "",
                text
            };
        })
        .get()
        .filter(Boolean);
}

function buildHtmlContent($c, blocks, maxLength = CONTENT_HTML_LIMIT) {
    if (blocks.length) {
        const htmlParts = [];
        let textLength = 0;

        for (const block of blocks) {
            if (htmlParts.length && textLength + block.text.length > maxLength) break;
            htmlParts.push(block.html);
            textLength += block.text.length;
        }

        return htmlParts.join('\n') || blocks[0].html;
    }

    const htmlContent = $c('body').html() || $c.html() || "";
    if (htmlContent.length <= maxLength) return htmlContent;

    const fallbackText = truncateTextAtBoundary($c.text().replace(/\s+/g, ' '), maxLength);
    return fallbackText ? `<p>${escapeHtml(fallbackText)}</p>` : htmlContent;
}

function buildTextSnippet($c, blocks, htmlContent, maxLength = SNIPPET_TEXT_LIMIT) {
    if (blocks.length) {
        const snippetParts = [];
        let snippetLength = 0;

        for (const block of blocks) {
            if (snippetParts.length && snippetLength + block.text.length > maxLength) break;
            if (!snippetParts.length && block.text.length > maxLength) {
                return truncateTextAtBoundary(block.text, maxLength);
            }
            snippetParts.push(block.text);
            snippetLength += block.text.length;
        }

        if (snippetParts.length) return snippetParts.join('\n\n');
    }

    return truncateTextAtBoundary((htmlContent || $c.text() || "").replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' '), maxLength);
}

function extractArticleContentFromCheerio($c, options = {}) {
    const maxHtmlLength = options.maxHtmlLength || CONTENT_HTML_LIMIT;
    const maxSnippetLength = options.maxSnippetLength || SNIPPET_TEXT_LIMIT;

    const blocks = extractContentBlocks($c);
    const content = buildHtmlContent($c, blocks, maxHtmlLength);
    const snippet = buildTextSnippet($c, blocks, content, maxSnippetLength);

    return { content, snippet };
}

function extractArticleContent(rawContent, options = {}) {
    const $c = cheerio.load(rawContent || "", { decodeEntities: true });
    $c('script, style, iframe, form, figure, figcaption, video, audio').remove();
    $c('*').removeAttr('style').removeAttr('srcset').removeAttr('sizes')
        .removeAttr('fetchpriority').removeAttr('decoding');
    return extractArticleContentFromCheerio($c, options);
}

function createParser() {
    return new Parser({
        headers: {
            'User-Agent': USER_AGENT,
            'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
            'Accept-Language': 'en-US,en;q=0.9',
        },
        customFields: {
            feed: [
                ['sy:updatePeriod', 'updatePeriod'],
                ['sy:updateFrequency', 'updateFrequency']
            ],
            item: [
                ['media:content', 'mediaContent', { keepArray: true }],
                ['media:thumbnail', 'mediaThumbnail'],
                ['enclosure', 'enclosure'],
                ['content:encoded', 'contentEncoded']
            ]
        }
    });
}

const SHEET_TSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRUveH7tPtcCI0gLuCL7krtgpLPPo_nasbZqxioFhftwSrAykn3jOoJVwPzsJnnl5XzcO8HhP7jpk2_/pub?gid=0&single=true&output=tsv";
const TRANSLATIONS_CSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRUveH7tPtcCI0gLuCL7krtgpLPPo_nasbZqxioFhftwSrAykn3jOoJVwPzsJnnl5XzcO8HhP7jpk2_/pub?gid=204734258&single=true&output=csv";
const GEOS_TSV_URL = "https://docs.google.com/spreadsheets/d/e/2PACX-1vRUveH7tPtcCI0gLuCL7krtgpLPPo_nasbZqxioFhftwSrAykn3jOoJVwPzsJnnl5XzcO8HhP7jpk2_/pub?gid=1455134188&single=true&output=tsv";

function parseTranslations(csv) {
    const rows = parseCsv(csv, { bom: true, skip_empty_lines: true });
    if (!rows.length || rows[0][0] !== 'Group' || rows[0][1] !== 'Key' || rows[0].length < 3) {
        throw new Error('Invalid translations sheet header');
    }
    const languages = rows[0].slice(2).map(language => language.trim());
    const translations = {};
    languages.forEach(language => { translations[language] = {}; });
    rows.slice(1).forEach(row => {
        const key = row[1].trim();
        if (key) languages.forEach((language, index) => {
            translations[language][key] = row[index + 2].trim();
        });
    });
    return translations;
}

function parseFeedRows(rows, header) {
    let logoIndex = 11;
    let darkIndex = 8;
    if (header !== undefined) {
        const columns = header.replace(/^\uFEFF/, '').split('\t').map(value => value.trim().toLowerCase());
        if (columns[8] === 'logo' && columns[9] === 'negative logo' &&
            columns[10] === 'id' && columns[11] === 'parent (original language)') {
            logoIndex = 8;
            darkIndex = 9;
        } else if (columns[8] !== 'negative logo' || columns[9] !== 'id' ||
            columns[10] !== 'parent (original language)' || columns[11] !== 'logo') {
            throw new Error('Invalid source sheet columns: expected logo, negative logo, ID and parent in the supported order');
        }
    }
    return rows.map(row => {
        const c = row.split('\t').map(v => v ? v.trim() : '');
        if (!c[2] && !c[darkIndex + 1]) return null;
        let logoUrl = c[logoIndex] || '';
        if (logoUrl) {
            try {
                const url = new URL(logoUrl);
                if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new Error('Expected HTTP or HTTPS');
            } catch (error) {
                console.warn(`Invalid logo URL for ${c[4] || c[1] || 'Source'}: ${logoUrl} (${error.message})`);
                logoUrl = '';
            }
        }
        return {
            category: c[0] || "General",
            feedName: c[1] || "Unnamed",
            rssUrl: c[2] || "",
            websiteUrl: c[3] || "",
            nameChecked: c[4] || c[1] || "Source",
            sheetDesc: c[5] || "",
            lang: (c[6] || "fi").toLowerCase(),
            scope: c[7] || "World",
            logoUrl,
            isDarkLogo: (c[darkIndex] || "").toUpperCase() === "TRUE" || c[darkIndex] === "1",
            feedId: c[darkIndex + 1] || "",
            parentId: c[darkIndex + 2] || ""
        };
    }).filter(f => f !== null);
}

function validateFeedBundles(feeds) {
    const counts = new Map();
    feeds.forEach(feed => {
        if (feed.feedId) counts.set(feed.feedId, (counts.get(feed.feedId) || 0) + 1);
    });
    const roots = new Set(feeds.filter(feed => feed.feedId && !feed.parentId && counts.get(feed.feedId) === 1)
        .map(feed => feed.feedId));
    feeds.forEach(feed => {
        if (!feed.feedId || counts.get(feed.feedId) !== 1) {
            console.warn(`Invalid or duplicate feed ID for ${feed.nameChecked}: ${feed.feedId || '(missing)'}`);
            feed.bundleId = '';
        } else if (feed.parentId && !roots.has(feed.parentId)) {
            console.warn(`Invalid original feed ID for ${feed.nameChecked}: ${feed.parentId}`);
            feed.bundleId = feed.feedId;
        } else {
            feed.bundleId = feed.parentId || feed.feedId;
        }
    });
}

function findArticleFeed(article, feeds, feedsById) {
    if (article.feedId) {
        const feed = feedsById.get(article.feedId);
        if (feed || article.bundleId || !['TRUE', 'FALSE'].includes(article.feedId) || !article.originalRssUrl) {
            return feed;
        }
    }
    const candidates = feeds.filter(candidate =>
        candidate.nameChecked === article.sourceTitle && candidate.lang === article.lang &&
        (!article.originalRssUrl || candidate.rssUrl === article.originalRssUrl)
    );
    return candidates.length === 1 ? candidates[0] : null;
}

function attachFeedMetadata(articles, feeds) {
    const feedsById = new Map(feeds.filter(feed => feed.feedId).map(feed => [feed.feedId, feed]));
    articles.forEach(article => {
        if (!article) return;
        const feed = findArticleFeed(article, feeds, feedsById);
        if (!feed && (!article.feedId || ['TRUE', 'FALSE'].includes(article.feedId))) {
            console.warn(`Cannot uniquely identify retained article source: ${article.sourceTitle}`);
        }
        if (feed) {
            article.feedId = feed.feedId;
            article.bundleId = feed.bundleId;
            if (feed.logoUrl) article.sourceLogo = feed.logoUrl;
            article.isDarkLogo = feed.isDarkLogo;
        }
    });
}

function buildSourceData(articles, feeds, now) {
    const feedsById = new Map(feeds.filter(feed => feed.feedId).map(feed => [feed.feedId, feed]));
    const sourceStats = { __meta: { last_updated: now.toLocaleString('fi-FI', { timeZone: 'Europe/Helsinki' }) } };
    const articlesBySource = {};
    articles.forEach(art => {
        const feed = findArticleFeed(art, feeds, feedsById);
        const key = art.bundleId ? `bundle:${art.bundleId}` : art.sourceTitle;
        const fileKey = art.bundleId
            ? `bundle_${Buffer.from(art.bundleId).toString('hex')}`
            : key.replace(/[^a-z0-9]/gi, '_').toLowerCase();
        if (!articlesBySource[fileKey]) articlesBySource[fileKey] = [];
        articlesBySource[fileKey].push(art);
        if (!sourceStats[key]) {
            sourceStats[key] = {
                file: `${fileKey}.json`, count: 0, category: art.sheetCategory || 'General',
                description: art.sourceDescription || '', lang: art.lang || 'en',
                scope: art.scope || 'World', name: art.sourceTitle, websiteUrl: feed?.websiteUrl || '', variants: []
            };
        }
        sourceStats[key].count++;
        if (feed && feed.bundleId) {
            let variant = sourceStats[key].variants.find(item => item.id === feed.feedId);
            if (!variant) {
                variant = {
                    id: feed.feedId, name: feed.nameChecked, lang: feed.lang, scope: feed.scope,
                    category: feed.category, websiteUrl: feed.websiteUrl || '',
                    original: feed.feedId === feed.bundleId, count: 0
                };
                sourceStats[key].variants.push(variant);
            }
            variant.count++;
        }
    });
    feeds.forEach(feed => {
        const info = feed.bundleId && sourceStats[`bundle:${feed.bundleId}`];
        if (info && !info.variants.some(variant => variant.id === feed.feedId)) {
            info.variants.push({
                id: feed.feedId, name: feed.nameChecked, lang: feed.lang, scope: feed.scope,
                category: feed.category, websiteUrl: feed.websiteUrl || '',
                original: feed.feedId === feed.bundleId, count: 0
            });
        }
    });
    return { sourceStats, articlesBySource };
}

function loadPreviousArticles(sourcesDir, statsFile, mainFile) {
    const articles = [];
    if (fs.existsSync(statsFile)) {
        const stats = JSON.parse(fs.readFileSync(statsFile, 'utf8'));
        const files = new Set(Object.values(stats).map(info => info.file).filter(Boolean));
        for (const file of files) {
            const sourcePath = path.join(sourcesDir, file);
            if (!fs.existsSync(sourcePath)) {
                console.warn(`Previous source file missing: ${sourcePath}`);
                continue;
            }
            const sourceArticles = JSON.parse(fs.readFileSync(sourcePath, 'utf8'));
            if (!Array.isArray(sourceArticles)) throw new Error(`Invalid source file: ${sourcePath}`);
            articles.push(...sourceArticles);
        }
    }
    if (fs.existsSync(mainFile)) {
        const mainArticles = JSON.parse(fs.readFileSync(mainFile, 'utf8'));
        if (!Array.isArray(mainArticles)) throw new Error(`Invalid main feed: ${mainFile}`);
        articles.push(...mainArticles);
    }
    return articles;
}

function retainFailedFeedArticles(articles, failedFeeds) {
    return articles.filter(article => failedFeeds.some(feed =>
        article.feedId && feed.feedId
            ? article.feedId === feed.feedId && article.originalRssUrl === feed.rssUrl
            : article.sourceTitle === feed.nameChecked && article.originalRssUrl === feed.rssUrl
    ));
}

function filterArticles(articles, now) {
    const seen = new Set();
    const maxFutureTime = now.getTime() + 10 * 60000;
    return articles.filter(art => {
        if (!art || !art.link) return false;
        if (art.pubDate) {
            const artTime = new Date(art.pubDate).getTime();
            if (isNaN(artTime) || artTime > maxFutureTime) return false;
        }
        const key = JSON.stringify([art.feedId || art.sourceTitle, art.originalRssUrl || '',
            art.link.split('#')[0].trim()]);
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
    });
}

function buildLatestFeed(articles) {
    const days = {};
    articles.forEach(art => {
        const day = art.pubDate ? art.pubDate.split('T')[0] : '';
        if (!days[day]) days[day] = {};
        const source = art.sourceTitle || 'Muu';
        if (!days[day][source]) days[day][source] = [];
        days[day][source].push(art);
    });

    const latest = [];
    Object.keys(days).sort().reverse().forEach(day => {
        const sources = Object.values(days[day]);
        sources.forEach(items => items.sort((a, b) => new Date(b.pubDate) - new Date(a.pubDate)));
        for (let i = 0; sources.some(items => i < items.length); i++) {
            sources.forEach(items => {
                if (items[i]) latest.push(items[i]);
            });
        }
    });
    return latest.slice(0, 1000);
}

async function getSourceLogo(feedContent, domain, sourceName, logoCache) {
    // 1. Check multiple RSS feed image metadata fields
    if (feedContent) {
        const rssLogo = (feedContent.image && feedContent.image.url) ||
            (feedContent.logo && feedContent.logo.url) ||
            (feedContent.icon && feedContent.icon.url) ||
            (feedContent.itunes && feedContent.itunes.image && feedContent.itunes.image.url);
        if (rssLogo) {
            console.log(`[LOGO] ${sourceName}: RSS feed image: ${rssLogo.substring(0, 80)}`);
            return rssLogo;
        }
    }

    if (!domain) return null;
    const cached = logoCache[domain];
    if (cached && Number.isFinite(cached.checkedAt) &&
        (typeof cached.url === 'string' || cached.url === null) &&
        Date.now() >= cached.checkedAt && Date.now() - cached.checkedAt < LOGO_CACHE_INTERVAL) {
        return cached.url;
    }

    // 2. Try favicon/logo services in order
    const services = [
        { name: 'Google Favicon', url: `https://www.google.com/s2/favicons?sz=128&domain=${domain}` },
        { name: 'DuckDuckGo Icon', url: `https://icons.duckduckgo.com/ip3/${domain}.ico` },
        { name: 'Bing Favicon', url: `https://www.bing.com/favicon.ico?domain=${domain}` },
        { name: 'Direct favicon', url: `https://${domain}/favicon.ico` },
        { name: 'Apple touch icon', url: `https://${domain}/apple-touch-icon.png` },
        { name: 'Clearbit Logo', url: `https://logo.clearbit.com/${domain}` },
    ];

    for (const service of services) {
        try {
            await axios.head(service.url, {
                timeout: 3000,
                validateStatus: s => s < 400,
                httpsAgent: httpsAgent
            });
            console.log(`[LOGO] ${sourceName}: ${service.name}: ${service.url}`);
            logoCache[domain] = { url: service.url, checkedAt: Date.now() };
            return service.url;
        } catch (e) {
            // try next service
        }
    }

    console.log(`[LOGO] ${sourceName}: all logo sources failed`);
    if (cached && typeof cached.url === 'string' && cached.url) {
        console.warn(`[LOGO] ${sourceName}: keeping the previous logo until the next check`);
        logoCache[domain] = { url: cached.url, checkedAt: Date.now() };
        return cached.url;
    }
    logoCache[domain] = { url: null, checkedAt: Date.now() };
    return null;
}

async function run() {
    let failedFeeds = [];
    const failedFeedSources = [];
    let allArticles = [];
    const now = new Date();
    const sourcesDir = path.join(__dirname, 'sources');
    const cacheFile = path.join(__dirname, '.feed-cache', 'feeds.json');
    const feedCache = readCache(cacheFile);
    const logoCacheFile = path.join(__dirname, '.feed-cache', 'logos.json');
    const logoCache = readCache(logoCacheFile);

    try {
        const previousArticles = loadPreviousArticles(sourcesDir, 'stats.json', 'data.json');

        const cacheBuster = `&cb=${Date.now()}`;

        // --- 2. TRANSLATIONS FETCH (RE-INSTATED) ---
        console.log("Updating translations from Sheets...");

        const transRes = await axios.get(TRANSLATIONS_CSV_URL + cacheBuster);
        const transObj = parseTranslations(transRes.data);

        fs.writeFileSync('translations.json', JSON.stringify(transObj, null, 2));
        console.log("translations.json updated.");

        // --- 2.5 GEOS HIERARCHY FETCH ---
        // A failure here (e.g. the Geos sheet is not published) must not stop the news update;
        // the previously saved location-hierarchy.json stays in use.
        try {
        console.log("Fetching location hierarchy from Sheets...");
        const geosRes = await axios.get(GEOS_TSV_URL + cacheBuster);
        if (typeof geosRes.data !== 'string' || /^\s*<(!doctype|html)/i.test(geosRes.data)) {
            throw new Error("Geos sheet did not return TSV data");
        }
        const geosRows = geosRes.data.split(/\r?\n/).filter(r => r.trim() !== '');
        
        const locationHierarchy = {};
        const locationsByParent = {};
        
        // Parse Geos data: Location | Parent
        geosRows.slice(1).forEach(row => {
            const [location, parent] = row.split('\t').map(v => v ? v.trim() : '');
            if (location) {
                locationHierarchy[location] = {
                    parent: parent || null,
                    children: []
                };
                if (!locationsByParent[parent]) {
                    locationsByParent[parent] = [];
                }
                locationsByParent[parent].push(location);
            }
        });
        
        // Build children arrays
        Object.entries(locationsByParent).forEach(([parent, children]) => {
            if (parent && locationHierarchy[parent]) {
                locationHierarchy[parent].children = children;
            }
        });
        
        fs.writeFileSync('location-hierarchy.json', JSON.stringify(locationHierarchy, null, 2));
        console.log("location-hierarchy.json updated.");
        } catch (geosError) {
            console.warn(`Location hierarchy not updated, keeping existing file: ${geosError.message}`);
        }


        console.log("Fetching feed list from Google Sheets (TSV)...");
        const response = await axios.get(SHEET_TSV_URL + cacheBuster);
        const [header, ...sheetRows] = response.data.split(/\r?\n/);
        const rows = sheetRows.filter(row => row.trim() !== '');

        const feeds = parseFeedRows(rows, header);
        validateFeedBundles(feeds);

        // 3.1 RSS-HAKU
        const rssFeeds = feeds.filter(f => f.rssUrl && f.rssUrl.length > 10);
        for (const feed of rssFeeds) {
            try {
                console.log(`[RSS] ${feed.nameChecked}: ${feed.rssUrl}`);
                await processRSS(feed, allArticles, feedCache, logoCache);
                await new Promise(r => setTimeout(r, 600));
            } catch (e) {
                console.error(`RSS-virhe kohteessa ${feed.nameChecked}: ${e.message}`);
                failedFeeds.push(`RSS: ${feed.nameChecked}: ${e.message}`);
                failedFeedSources.push(feed);
            }
        }
        if (rssFeeds.length && failedFeedSources.length === rssFeeds.length) {
            throw new Error('All RSS feeds failed; keeping the previous published data');
        }
        const feedUrls = new Set(feeds.map(feed => feed.rssUrl).filter(Boolean));
        Object.keys(feedCache).forEach(url => {
            if (!feedUrls.has(url)) delete feedCache[url];
        });
        writeCache(cacheFile, feedCache);
        writeCache(logoCacheFile, logoCache);

        attachFeedMetadata(previousArticles, feeds);
        allArticles.push(...retainFailedFeedArticles(previousArticles, failedFeedSources));
        // Articles retained from earlier runs may predate feed identifiers.
        attachFeedMetadata(allArticles, feeds);

        // --- 4. DUPLIKAATTIEN POISTO JA SUODATUS ---
        allArticles = filterArticles(allArticles, now);

        // --- 5. TALLENNUS ARKISTOIHIN JA TILASTOIHIN (METATIEDOILLA) ---
        const { sourceStats, articlesBySource } = buildSourceData(allArticles, feeds, now);

        if (!fs.existsSync(sourcesDir)) fs.mkdirSync(sourcesDir, { recursive: true });
        Object.keys(articlesBySource).forEach(key => {
            fs.writeFileSync(path.join(sourcesDir, `${key}.json`), JSON.stringify(articlesBySource[key], null, 2));
        });

        // --- 7. LOPULLINEN TALLENNUS ---
        fs.writeFileSync('data.json', JSON.stringify(buildLatestFeed(allArticles), null, 2));
        fs.writeFileSync('stats.json', JSON.stringify(sourceStats, null, 2));

        fs.writeFileSync('failed_feeds.txt', failedFeeds.join('\n'));
        
        // Generate error report
        const errorReport = generateErrorReport(failedFeeds);
        fs.writeFileSync('FEED_ERROR_REPORT.md', errorReport);
        
        console.log(`Success! data.json, stats.json, and translations.json updated.`);
        if (failedFeeds.length > 0) {
            console.log(`⚠️  ${failedFeeds.length} feeds had errors. See FEED_ERROR_REPORT.md`);
        }
    } catch (error) {
        console.error("Critical error:", error);
        process.exit(1);
    }
}
async function processRSS(feed, allArticles, feedCache = {}, logoCache = {}) {
    const feedContent = await fetchFeed({
        url: feed.rssUrl, entries: feedCache, parser: createParser(), axios
    });

    // 1. Extract feed description
    const sourceDescription = cleanupSourceDescription(feed.sheetDesc || (feedContent.description || ""), {
        sourceTitle: feed.nameChecked
    });

    // 2. Extract logo (multi-level fallback system)
    let sourceLogo = feed.logoUrl || null;
    try {
        // Try feed-specified link first, then article link, then RSS URL
        if (!sourceLogo) {
            const linkToParse = feedContent.link || (feedContent.items[0] && feedContent.items[0].link) || feed.rssUrl;
            const domain = linkToParse ? new URL(linkToParse).hostname : null;
            sourceLogo = await getSourceLogo(feedContent, domain, feed.nameChecked, logoCache);
        }
    } catch (e) {
        // If URL is invalid (e.g., just a path), don't crash the process
        console.log(`[WARNING] Logo fetch failed for ${feed.nameChecked}: ${e.message}`);
    }

    const items = feedContent.items
        .map(item => {
            // --- 1. Date: robust, only keep valid dates ---
            const rawDate = item.pubDate || item.published || item.updated || item.isoDate || null;
            let isoDate = null;
            if (rawDate) {
                const d = new Date(rawDate);
                if (!isNaN(d.getTime())) isoDate = d.toISOString();
            }

            // --- 2. Robust Link Extraction (Atom & RSS) ---
            let articleLink = "";
            if (typeof item.link === "string") {
                articleLink = item.link;
            } else if (Array.isArray(item.link)) {
                const alternate = item.link.find(l => l.rel === 'alternate') || item.link[0];
                articleLink = alternate && alternate.href ? alternate.href : "";
            } else if (item.link && item.link.href) {
                articleLink = item.link.href;
            }
            if (articleLink) {
                if (articleLink.startsWith('https:/') && !articleLink.startsWith('https://')) {
                    articleLink = articleLink.replace('https:/', 'https://');
                }
                if (!articleLink.startsWith('http')) {
                    try {
                        articleLink = new URL(articleLink, feed.rssUrl).href;
                    } catch (e) {
                        console.error("Link correction failed:", articleLink);
                    }
                }
            }

            // --- 3. Image Extraction ---
            let img = null;
            // A) Try standard media fields
            const thumbnailUrl = item.mediaThumbnail?.$?.url || item.mediaThumbnail?.url;
            const mContent = item.mediaContent || item['media:content'];
            if (mContent) {
                const mediaArray = Array.isArray(mContent) ? mContent : [mContent];
                let maxW = 0;
                mediaArray.forEach(m => {
                    const currentUrl = m.url || m.$?.url;
                    const currentWidth = parseInt(m.width || m.$?.width || 0);
                    if (currentUrl && (currentWidth > maxW || !img)) {
                        maxW = currentWidth;
                        img = currentUrl;
                    }
                });
                // A thumbnail that also appears as media content identifies the article image.
                if (thumbnailUrl && mediaArray.some(m => (m.url || m.$?.url) === thumbnailUrl)) {
                    img = thumbnailUrl;
                }
            }
            // B) Try mediaThumbnail
            if (!img && thumbnailUrl) {
                img = thumbnailUrl;
            }
            // C) Try enclosure
            if (!img && item.enclosure && item.enclosure.url) {
                img = item.enclosure.url;
            }

            // --- 4. Content Extraction & Cleaning ---
            const rawContent = item['content:encoded'] || item.contentEncoded || item.content || item.description || "";
            const $c = cheerio.load(rawContent, { decodeEntities: true });

            // D) If no image yet, try finding an image from HTML content
            if (!img) {
                // Try <picture>
                const firstPicture = $c('picture').filter((_, el) =>
                    !$c(el).find('img').toArray().some(image => isEmojiImage($c(image)))
                ).first();
                if (firstPicture.length) {
                    const source = firstPicture.find('source[data-srcset], source[srcset]').first();
                    if (source.length && !isEmojiImage(source)) {
                        const srcset = source.attr('data-srcset') || source.attr('srcset');
                        if (srcset) {
                            const firstCandidate = srcset.trim().split(',')[0].trim();
                            img = firstCandidate.split(/\s+/)[0] || null;
                        }
                    }
                    if (!img) {
                        const picImg = firstPicture.find('img').first();
                        if (picImg.length) {
                            img = picImg.attr('data-src') || picImg.attr('data-lazy-src') || picImg.attr('src');
                        }
                    }
                }
                // Fallback: any <img>, including common lazy-loading attributes (ignore pixels)
                if (!img) {
                    $c('img').each((_, el) => {
                        const image = $c(el);
                        if (isEmojiImage(image)) return true;
                        const w = image.attr('width');
                        const h = image.attr('height');
                        if (w !== undefined && h !== undefined && parseInt(w) <= 1 && parseInt(h) <= 1) {
                            return true;
                        }
                        const srcset = image.attr('data-srcset') || image.attr('srcset');
                        img = image.attr('data-src') || image.attr('data-lazy-src') || image.attr('src');
                        if (!img && srcset) {
                            img = srcset.trim().split(',')[0].trim().split(/\s+/)[0] || null;
                        }
                        return !img;
                    });
                }
            }

            // E) Absolute image URL if needed
            if (img && !img.startsWith('http') && !img.startsWith('//')) {
                const baseUrl = articleLink || feed.rssUrl;
                try {
                    img = new URL(img, baseUrl).href;
                } catch (e) {
                    console.log(`[WARNING] ${feed.nameChecked}: image URL correction failed: ${img}`);
                    img = null;
                }
            }
            // (optional: log images)
            // if (img) console.log(`[IMAGE] ${feed.nameChecked}: image selected: ${img.substring(0, 80)}`);

            // F) Clean up unwanted tags and attributes in HTML
            $c('img').each((_, el) => {
                const w = $c(el).attr('width');
                const h = $c(el).attr('height');
                if (w !== undefined && h !== undefined && parseInt(w) <= 1 && parseInt(h) <= 1) {
                    $c(el).remove();
                }
            });
            $c('script, style, iframe, form, figure, figcaption, video, audio').remove();
            $c('*').removeAttr('style').removeAttr('srcset').removeAttr('sizes')
                .removeAttr('fetchpriority').removeAttr('decoding');
            // G) Safe HTML for detail view
            const { content: htmlContent, snippet: baseSnippet } = extractArticleContentFromCheerio($c);

            // H) Safe plaintext snippet for list views
            let textSnippet = cleanupSnippet(baseSnippet, { title: item.title });
            if (!textSnippet) {
                textSnippet = cleanupSnippet(htmlContent, { title: item.title });
            }

            // I) Final image URL cleaning
            let finalImg = img && typeof img === "string" ? img.replace(/&amp;/g, '&') : null;

            // J) Description fallback
            const finalDescription = sourceDescription;

            return {
                title: normalizeContent(item.title),
                link: articleLink,
                pubDate: isoDate,
                content: htmlContent,
                snippet: textSnippet,
                creator: item.creator || item.author || "",
                sourceTitle: feed.nameChecked,
                feedId: feed.feedId,
                bundleId: feed.bundleId,
                sheetCategory: feed.category,
                enforcedImage: finalImg,
                sourceDescription: finalDescription,
                sourceLogo: sourceLogo,
                lang: feed.lang,
                scope: feed.scope,
                isDarkLogo: feed.isDarkLogo,
                originalRssUrl: feed.rssUrl
            };
        });
    allArticles.push(...items);
}

if (require.main === module) {
    run().then(() => {
        console.log("Run completed successfully.");
        process.exit(0);
    }).catch(err => {
        console.error("Run failed:", err);
        process.exit(1);
    });
}

module.exports = {
    extractArticleContent,
    extractArticleContentFromCheerio,
    normalizeContent,
    truncateTextAtBoundary,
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
    buildLatestFeed,
    processRSS
};
