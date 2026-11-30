// app.js - Encapsulated in IIFE to prevent global variable pollution
(function () {
    // Constants
    const CONTENT_PREVIEW_LINES = 5;
    const PAGE_SIZE = 50;
    // State variables
    let allArticles = [];
    let displayedCount = 0;
    let masonry;
    let isLoading = false;
    let isBookmarksView = false;
    let currentCategory = 'All';
    let statsData = null;
    let mainFeedCache = null;
    let dataRequest = 0;
    let translations = {};
    let topicOrder = new Map();
    let locationHierarchy = {};
    // null means every location/language is selected, so no filtering applies
    let selectedLocations = null;
    let selectedLanguages = null;
    let currentScope = 'all';
    let currentSourceFile = 'data.json';
    let scrollObserver = null;
    let pendingOperation = false;
    let sourcePreferences = null;
    let currentSourceName = null;
    let bundleLanguageChoices = {};
    let isTouchDevice = () => {
        return (('ontouchstart' in window) || (navigator.maxTouchPoints > 0) || (navigator.msMaxTouchPoints > 0));
    };
    let activeConfirmationRow = null;

    function sourceKey(article) {
        if (article.bundleId) return `bundle:${article.bundleId}`;
        if (statsData) {
            const matches = Object.entries(statsData).filter(([key, info]) =>
                key.startsWith('bundle:') && Array.isArray(info.variants) &&
                info.variants.some(variant => variant.name === article.sourceTitle &&
                    (!article.lang || variant.lang === article.lang))
            );
            if (matches.length === 1) return matches[0][0];
        }
        return article.sourceTitle;
    }

    function bundleSelection(key) {
        const info = statsData && statsData[key];
        if (!info || !Array.isArray(info.variants) || !info.variants.length) return null;
        const result = window.chooseBundleLanguage(
            info.variants, getPrimaryLanguage(), languageMatches, locationMatches, bundleLanguageChoices[key]
        );
        if (result.choice && result.choice !== bundleLanguageChoices[key]) {
            bundleLanguageChoices[key] = result.choice;
            try {
                localStorage.setItem('openmag_bundle_languages', JSON.stringify(bundleLanguageChoices));
            } catch (error) {
                console.error('Error saving bundle language choices:', error);
            }
        }
        return result.language;
    }

    function displaySourceInfo(key) {
        const info = statsData[key];
        if (!info.variants || !info.variants.length) return { ...info, name: info.name || key };
        const language = bundleSelection(key);
        const variant = info.variants.find(item => item.count > 0 && item.lang === language &&
            languageMatches(item.lang) && locationMatches(item.scope));
        return variant ? { ...info, ...variant } : null;
    }

    function topicSources(category) {
        return Object.keys(statsData || {}).filter(name =>
            name !== '__meta' && ((displaySourceInfo(name) || statsData[name]).category || 'General') === category
        );
    }

    function allSourceNames() {
        return Object.keys(statsData || {}).filter(name => name !== '__meta');
    }

    // Sources controlled by the toggle next to the view title, or null when the view has none
    function getTitleToggleScope() {
        if (isBookmarksView) return null;
        if (currentSourceFile !== 'data.json') {
            return currentSourceName ? { names: [currentSourceName], kind: 'source' } : null;
        }
        if (currentCategory === 'All') return { names: allSourceNames(), kind: 'all' };
        return { names: topicSources(currentCategory), kind: 'topic' };
    }

    function updateTitleToggle() {
        const toggle = document.getElementById('title-visibility-toggle');
        if (!toggle) return;
        const scope = getTitleToggleScope();
        toggle.hidden = !scope;
        if (!scope) return;
        const enabled = scope.names.filter(name => !sourcePreferences || sourcePreferences.isEnabled(name)).length;
        const state = enabled === scope.names.length ? 'true' : enabled === 0 ? 'false' : 'mixed';
        toggle.setAttribute('data-visible', state);
        toggle.disabled = !sourcePreferences || scope.names.length === 0;
        const hideKey = { source: 'ui.hide_source', topic: 'ui.hide_topic', all: 'ui.hide_all_sources' }[scope.kind];
        const showKey = { source: 'ui.display_source', topic: 'ui.display_topic', all: 'ui.show_all_sources' }[scope.kind];
        const label = state === 'true' ? t(hideKey) : t(showKey);
        toggle.setAttribute('aria-label', label);
        toggle.title = label;
    }

    function setupTitleToggle() {
        const toggle = document.getElementById('title-visibility-toggle');
        const title = document.getElementById('current-view-title');
        if (!toggle || !title) return;
        toggle.addEventListener('click', () => {
            const scope = getTitleToggleScope();
            if (!scope || !sourcePreferences || scope.names.length === 0) return;
            try {
                const allEnabled = scope.names.every(name => sourcePreferences.isEnabled(name));
                sourcePreferences.setEnabled(scope.names, !allEnabled);
            } catch (error) {
                console.error('Error saving source preferences:', error);
                syncSourceControls();
                window.alert(t('msg.source_preferences_save_error'));
                return;
            }
            refreshSourceSelection();
        });
        // The title is rewritten by many view changes; follow it to refresh the toggle
        new MutationObserver(updateTitleToggle).observe(title, { childList: true, characterData: true, subtree: true });
    }

    function syncSourceControls() {
        updateTitleToggle();
        // Update all source visibility toggles (sidebar and cards)
        document.querySelectorAll('[data-preference-source]').forEach(toggle => {
            const sourceName = toggle.dataset.preferenceSource;
            const isEnabled = !sourcePreferences || sourcePreferences.isEnabled(sourceName);
            updateVisibilityToggle(toggle, isEnabled);
            if (toggle.disabled !== undefined) toggle.disabled = !sourcePreferences;
            const label = isEnabled ? t('ui.display_source') : t('ui.hide_source');
            toggle.setAttribute('aria-label', label);
        });
        
        // Update topic toggles
        document.querySelectorAll('[data-preference-topic]').forEach(toggle => {
            const topic = toggle.dataset.preferenceTopic;
            const names = topicSources(topic);
            const enabled = names.filter(name => !sourcePreferences || sourcePreferences.isEnabled(name)).length;
            const isAllEnabled = enabled === names.length;
            const isSomeEnabled = enabled > 0;
            const isMixed = isSomeEnabled && !isAllEnabled;
            
            if (isMixed) {
                updateVisibilityToggle(toggle, 'mixed');
            } else {
                updateVisibilityToggle(toggle, isAllEnabled);
            }
            
            if (toggle.disabled !== undefined) toggle.disabled = !sourcePreferences || names.length === 0;
            const label = isAllEnabled ? t('ui.display_topic') : t('ui.hide_topic');
            toggle.setAttribute('aria-label', label);
        });
        
        document.querySelectorAll('[data-preference-all]').forEach(toggle => {
            const names = allSourceNames();
            const enabled = names.filter(name => !sourcePreferences || sourcePreferences.isEnabled(name)).length;
            updateVisibilityToggle(toggle, enabled > 0 && enabled < names.length ? 'mixed' : enabled === names.length);
            toggle.disabled = !sourcePreferences || names.length === 0;
            toggle.setAttribute('aria-label', enabled === names.length ? t('ui.hide_all_sources') : t('ui.show_all_sources'));
        });

        // Update sidebar source items visibility state
        document.querySelectorAll('.source-item').forEach(item => {
            const toggle = item.querySelector('[data-preference-source]');
            if (toggle) {
                const isEnabled = !sourcePreferences || sourcePreferences.isEnabled(toggle.dataset.preferenceSource);
                updateVisibilityToggle(toggle, isEnabled);
                item.setAttribute('data-visible', isEnabled ? 'true' : 'false');
            }
        });
    }

    function updateVisibilityToggle(toggle, state) {
        if (state === 'mixed') {
            toggle.setAttribute('data-visible', 'mixed');
        } else if (state) {
            toggle.setAttribute('data-visible', 'true');
        } else {
            toggle.setAttribute('data-visible', 'false');
        }
        return state;
    }

    function showTouchConfirmation(button, sourceName, isTopic, onConfirm) {
        // Hide any existing confirmation row
        if (activeConfirmationRow && activeConfirmationRow !== button) {
            const existingRow = document.getElementById(activeConfirmationRow);
            if (existingRow) existingRow.classList.remove('active');
        }
        
        // Find or create confirmation row
        let confirmationId = `confirm-${sourceName.replace(/[^a-z0-9]/gi, '-')}`;
        let confirmationRow = document.getElementById(confirmationId);
        
        if (!confirmationRow) {
            confirmationRow = document.createElement('div');
            confirmationRow.id = confirmationId;
            confirmationRow.className = 'visibility-confirmation-row';
            
            const text = document.createElement('span');
            text.className = 'visibility-confirmation-text';
            text.textContent = button.dataset.preferenceAll !== undefined
                ? t('ui.hide_all_sources')
                : isTopic ? t('ui.hide_topic') : t('ui.hide_source');
            confirmationRow.appendChild(text);
            
            const buttonContainer = document.createElement('div');
            buttonContainer.className = 'visibility-confirmation-buttons';
            
            const confirmBtn = document.createElement('button');
            confirmBtn.className = 'visibility-confirm-btn';
            confirmBtn.textContent = t('ui.apply');
            confirmBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                confirmationRow.classList.remove('active');
                activeConfirmationRow = null;
                onConfirm();
            });
            
            const cancelBtn = document.createElement('button');
            cancelBtn.className = 'visibility-cancel-btn';
            cancelBtn.textContent = t('ui.reset_filters');
            cancelBtn.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                confirmationRow.classList.remove('active');
                activeConfirmationRow = null;
            });
            
            buttonContainer.appendChild(confirmBtn);
            buttonContainer.appendChild(cancelBtn);
            confirmationRow.appendChild(buttonContainer);
            
            // Insert after the button's parent item
            const parentItem = button.closest('.source-item, .category-header, .meta-info');
            if (parentItem && parentItem.nextSibling) {
                parentItem.parentNode.insertBefore(confirmationRow, parentItem.nextSibling);
            } else if (parentItem) {
                parentItem.parentNode.appendChild(confirmationRow);
            } else {
                document.body.appendChild(confirmationRow);
            }
        }
        
        confirmationRow.classList.add('active');
        activeConfirmationRow = confirmationId;
    }

    function refreshSourceSelection() {
        syncSourceControls();
        if (!isBookmarksView && currentSourceFile === 'data.json') {
            displayedCount = 0;
            clearGrid();
            displayArticles();
        }
    }

    function createVisibilityToggle(name, isTopic = false, isAll = false) {
        const button = document.createElement('button');
        button.className = 'visibility-toggle';
        button.type = 'button';
        
        const dot = document.createElement('div');
        dot.className = 'visibility-dot';
        button.appendChild(dot);
        
        if (isAll) {
            button.dataset.preferenceAll = '';
        } else if (isTopic) {
            button.dataset.preferenceTopic = name;
        } else {
            button.dataset.preferenceSource = name;
        }
        
        const handleToggle = () => {
            const names = isAll ? allSourceNames() : isTopic ? topicSources(name) : [name];
            if (!sourcePreferences || names.length === 0) return;
            
            try {
                // For mixed state topic, enable all; otherwise toggle
                const isMixed = button.getAttribute('data-visible') === 'mixed';
                if ((isTopic || isAll) && isMixed) {
                    sourcePreferences.setEnabled(names, true);
                } else {
                    const isCurrentlyEnabled = names.every(n => sourcePreferences.isEnabled(n));
                    sourcePreferences.setEnabled(names, !isCurrentlyEnabled);
                }
            } catch (error) {
                console.error('Error saving source preferences:', error);
                syncSourceControls();
                window.alert(t('msg.source_preferences_save_error'));
                return;
            }
            refreshSourceSelection();
        };
        
        button.addEventListener('click', (event) => {
            event.stopPropagation();
            
            // On touch devices, show confirmation instead of immediately toggling
            if (isTouchDevice()) {
                showTouchConfirmation(button, isAll ? '__all' : name, isTopic, handleToggle);
            } else {
                handleToggle();
            }
        });
        
        // Keyboard accessibility: Enter and Space (always immediate, no confirmation)
        button.addEventListener('keydown', (event) => {
            if (event.key === 'Enter' || event.key === ' ') {
                event.preventDefault();
                event.stopPropagation();
                handleToggle();
            }
        });
        
        return button;
    }

    function createPreferenceControl(name, isTopic = false) {
        const label = document.createElement('label');
        label.className = 'preference-switch';
        const input = document.createElement('input');
        input.type = 'checkbox';
        if (isTopic) input.dataset.preferenceTopic = name;
        else input.dataset.preferenceSource = name;
        label.appendChild(input);
        label.addEventListener('click', event => event.stopPropagation());
        input.addEventListener('change', () => {
            const names = isTopic ? topicSources(name) : [name];
            try {
                sourcePreferences.setEnabled(names, input.checked);
            } catch (error) {
                console.error('Error saving source preferences:', error);
                syncSourceControls();
                window.alert(t('msg.source_preferences_save_error'));
                return;
            }
            refreshSourceSelection();
        });
        return label;
    }

    // --- HELPERS ---
    function t(key, originalValue = null) {
        const lang = document.getElementById('uiLangFilter').value || 'en';
        if (translations[lang] && translations[lang][key]) return translations[lang][key];
        if (translations['en'] && translations['en'][key]) return translations['en'][key];
        return originalValue || (key.includes('.') ? key.split('.')[1].replace(/_/g, ' ') : key);
    }

    function readStoredSelection(key) {
        try {
            const value = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(value) && value.length > 0 && value.every(item => typeof item === 'string')) return value;
        } catch (error) {
            console.warn(`Ignoring invalid saved ${key}`);
        }
        return null;
    }

    function writeStoredSelection(key, value) {
        if (value) localStorage.setItem(key, JSON.stringify(value));
        else localStorage.removeItem(key);
    }

    // Unchecking everything is treated as selecting everything
    function readCheckedSelection(selector) {
        const boxes = Array.from(document.querySelectorAll(selector));
        const checked = boxes.filter(box => box.checked).map(box => box.value);
        return checked.length === 0 || checked.length === boxes.length ? null : checked;
    }

    function getPrimaryLanguage() {
        return document.getElementById('uiLangFilter').value || 'en';
    }

    function languageMatches(lang) {
        return !selectedLanguages || lang === getPrimaryLanguage() || selectedLanguages.includes(lang);
    }

    function locationMatches(scope) {
        return !selectedLocations || selectedLocations.includes(scope);
    }

    function getLatestNewsDescription() {
        const lastUpdate = statsData && statsData.__meta && statsData.__meta.last_updated;
        const description = t('ui.a_collection_of_the_latest_news_from_followed_sources');
        return lastUpdate ? `${description} ${t('ui.updated_')} ${lastUpdate}` : description;
    }

    function decodeHtml(html) {
        const txt = document.createElement("textarea");
        txt.innerHTML = html;
        return txt.value;
    }

    function normalizeText(text) {
        if (!text) return text;
        text = text.replace(/&nbsp;/gi, ' ');
        text = text.replace(/&#160;/g, ' ');
        text = text.replace(/[\u200B-\u200D\uFEFF\u2060\u061C\u200E\u200F\u180E]/g, '');
        text = text.replace(/\u00A0/g, ' ');
        text = text.replace(/\r\n/g, '\n');
        text = text.replace(/[ \t]+\n/g, '\n');
        text = text.replace(/\n{3,}/g, '\n\n');
        text = text.replace(/ {2,}/g, ' ');
        text = text.replace(/&amp;/gi, '&');
        text = text.replace(/&quot;/gi, '"');
        text = text.replace(/&#39;/g, "'");
        text = text.replace(/&lt;/gi, '<');
        text = text.replace(/&gt;/gi, '>');
        return text.trim();
    }

    function escapeRegExp(text) {
        return String(text || "").replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    }

    function stripMarkupToText(text) {
        if (!text) return "";
        const withBreaks = String(text)
            .replace(/<br\s*\/?>/gi, '\n')
            .replace(/<\/(p|li|blockquote|pre|div|section|article|h[1-6])>/gi, '\n\n')
            .replace(/<[^>]*>/g, ' ');

        return normalizeText(decodeHtml(withBreaks));
    }

    function comparableText(text) {
        return stripMarkupToText(text)
            .toLowerCase()
            .normalize('NFKD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^a-z0-9]+/g, '');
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

        return normalizeText(cleaned);
    }

    function isMetadataOnly(text) {
        if (!text) return true;
        const normalized = normalizeText(text);

        return /^the post .+ appeared first on .+\.?$/i.test(normalized)
            || /^(?:admin|editor|staff|kirjoittanut|posted by|by)\b.*(?:\d{1,2}[./-]\d{1,2}[./-]\d{2,4}|\b(?:mon|tue|wed|thu|fri|sat|sun)\b|\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b)/i.test(normalized)
            || /^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}(?:\s+(?:klo|at)\s+\d{1,2}[:.]\d{2}(?:[:.]\d{2})?)?$/i.test(normalized);
    }

    function isTitleLike(text, title = "") {
        const candidateComparable = comparableText(text);
        return Boolean(candidateComparable && title && candidateComparable === comparableText(title));
    }

    function cleanupPreviewText(text, title = "") {
        const normalized = stripMarkupToText(text);
        if (!normalized) return "";

        const cleaned = normalized
            .split(/\n{2,}/)
            .map(segment => stripKnownBoilerplate(segment, title))
            .filter(segment => comparableText(segment) && !isCallToActionOnly(segment) && !isMetadataOnly(segment) && !isTitleLike(segment, title))
            .join('\n\n');

        const result = normalizeText(cleaned);
        if (!result || isMetadataOnly(result) || isTitleLike(result, title)) return "";
        return result;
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

    function getPreviewText(item) {
        const snippet = cleanupPreviewText(item.snippet, item.title);
        const content = cleanupPreviewText(item.content, item.title);
        return content && (!snippet || content.startsWith(snippet)) ? content : snippet;
    }

    function updateArticlePreviews(cards) {
        const previews = Array.from(cards, card => card.querySelector('.article-preview'))
            .filter(preview => preview && preview.dataset.previewText);

        previews.forEach(preview => { preview.textContent = preview.dataset.previewText; });
        const overflowing = previews.map(preview => {
            const text = preview.dataset.previewText;
            const maxHeight = parseFloat(getComputedStyle(preview).lineHeight) * CONTENT_PREVIEW_LINES;
            const ends = Array.from(text.matchAll(/\S+/gu), match => match.index + match[0].length);
            return { preview, text, maxHeight, ends, low: 0, high: ends.length };
        }).filter(({ preview, maxHeight }) => preview.getBoundingClientRect().height > maxHeight + 0.5);

        // Batch writes and measurements to avoid a separate page layout for each card.
        while (overflowing.some(state => state.low < state.high)) {
            const active = overflowing.filter(state => state.low < state.high);
            active.forEach(state => {
                state.middle = Math.ceil((state.low + state.high) / 2);
                state.preview.textContent = state.text.slice(0, state.ends[state.middle - 1]) + '…';
            });
            active.forEach(state => {
                if (state.preview.getBoundingClientRect().height <= state.maxHeight + 0.5) {
                    state.low = state.middle;
                } else {
                    state.high = state.middle - 1;
                }
            });
        }

        overflowing.forEach(({ preview, text, ends, low }) => {
            preview.textContent = (low ? text.slice(0, ends[low - 1]) : '') + '…';
        });
    }

    function getSourceDescriptionText(item) {
        const cleaned = cleanupPreviewText(item && item.sourceDescription, "");
        if (!cleaned || isGenericSourceDescription(cleaned, item && item.sourceTitle)) return "";
        return cleaned;
    }

    function translationSlug(value) {
        return value.toString()
            .replace(/[\(\)\+]/g, '')
            .trim()
            .replace(/\s+/g, '_')
            .replace(/[^a-zA-Z0-9_]/g, '')
            .replace(/_+/g, '_')
            .toLowerCase();
    }

    function compareTopics(a, b) {
        const aIndex = topicOrder.get(`cat.${translationSlug(a)}`);
        const bIndex = topicOrder.get(`cat.${translationSlug(b)}`);
        if (aIndex === undefined && bIndex === undefined) return a.localeCompare(b);
        if (aIndex === undefined) return 1;
        if (bIndex === undefined) return -1;
        return aIndex - bIndex;
    }

    function getTranslation(group, value) {
        if (!value || value === 'All') return t(`${group}.general`);
        return t(`${group}.${translationSlug(value)}`);
    }

    function getTopicDescription(category) {
        const key = `cat.${translationSlug(category)}_sub`;
        const lang = getPrimaryLanguage();
        return (translations[lang] && translations[lang][key]) ||
            (translations.en && translations.en[key]) ||
            `${t('ui.latest_news_from_the_category')} ${getTranslation('cat', category)}`;
    }

    function resetFilters() {
        selectedLanguages = null;
        selectedLocations = null;
        writeStoredSelection('selectedLanguages', null);
        writeStoredSelection('selectedLocations', null);
        syncSettingsPanelFromFilters();
        updateView();
    }

    function resetFiltersFromPanel() {
        resetFilters();
        closeSettingsPanel();
    }

    function openHeaderPanel(name) {
        const panel = document.getElementById(`${name}-panel`);
        const btn = document.getElementById(`${name}-btn`);
        panel.hidden = false;
        panel.inert = false;
        void panel.offsetHeight;
        panel.classList.add('open');
        btn.classList.add('active');
        btn.setAttribute('aria-expanded', 'true');
    }

    function closeHeaderPanel(name) {
        const panel = document.getElementById(`${name}-panel`);
        const btn = document.getElementById(`${name}-btn`);
        if (!panel.classList.contains('open')) return;
        panel.inert = true;
        panel.classList.remove('open');
        btn.classList.remove('active');
        btn.setAttribute('aria-expanded', 'false');
        panel.addEventListener('transitionend', function handler() {
            panel.removeEventListener('transitionend', handler);
            if (!panel.classList.contains('open')) panel.hidden = true;
        });
    }

    function toggleSettingsPanel() {
        if (document.getElementById('settings-panel').classList.contains('open')) {
            closeSettingsPanel();
        } else {
            closeIntroPanel();
            syncSettingsPanelFromFilters();
            openHeaderPanel('settings');
        }
    }

    function closeSettingsPanel() {
        closeHeaderPanel('settings');
    }

    function toggleIntroPanel() {
        if (document.getElementById('intro-panel').classList.contains('open')) {
            closeIntroPanel();
        } else {
            closeSettingsPanel();
            openHeaderPanel('intro');
        }
    }

    function closeIntroPanel() {
        closeHeaderPanel('intro');
    }

    function renderIntro() {
        const container = document.getElementById('intro-content');
        container.replaceChildren();
        document.getElementById('intro-welcome').textContent = t('ui.welcome', 'Welcome to Openmag');
        const intro = t('ui.openmag_intro', 'Introduction unavailable.');
        intro.split(/\r?\n\s*\r?\n/).filter(paragraph => paragraph.trim()).forEach(paragraph => {
            const p = document.createElement('p');
            const links = /https?:\/\/[^\s<>"']+|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi;
            let lastIndex = 0;
            for (const match of paragraph.matchAll(links)) {
                let text = match[0];
                if (/^https?:/i.test(text)) text = text.replace(/[.,;:!?)\]}]+$/, '');
                p.append(document.createTextNode(paragraph.slice(lastIndex, match.index)));
                const link = document.createElement('a');
                link.textContent = text;
                link.href = /^https?:/i.test(text) ? text : `mailto:${text}`;
                p.append(link);
                lastIndex = match.index + text.length;
            }
            p.append(document.createTextNode(paragraph.slice(lastIndex)));
            container.append(p);
        });
    }

    function applySettingsPanel() {
        const selectedUiLang = document.getElementById('settings-ui-lang-select');

        selectedLanguages = readCheckedSelection('.content-language-checkbox');
        selectedLocations = readCheckedSelection('.location-checkbox');
        writeStoredSelection('selectedLanguages', selectedLanguages);
        writeStoredSelection('selectedLocations', selectedLocations);

        if (selectedUiLang) document.getElementById('uiLangFilter').value = selectedUiLang.value;
        updateUITranslations();
        syncSettingsPanelFromFilters();
        closeSettingsPanel();
        updateView();
    }

    function syncSettingsPanelFromFilters() {
        document.querySelectorAll('.content-language-checkbox').forEach(cb => {
            cb.checked = !selectedLanguages || selectedLanguages.includes(cb.value);
        });
        document.querySelectorAll('.location-checkbox').forEach(cb => {
            cb.checked = !selectedLocations || selectedLocations.includes(cb.value);
        });

        const uiLangSelect = document.getElementById('settings-ui-lang-select');
        if (uiLangSelect) uiLangSelect.value = getPrimaryLanguage();
        syncPrimaryLanguageCheckbox();
    }

    // The primary language always stays checked
    function syncPrimaryLanguageCheckbox() {
        const primary = getPrimaryLanguage();
        document.querySelectorAll('.content-language-checkbox').forEach(cb => {
            const isPrimary = cb.value === primary;
            if (isPrimary) cb.checked = true;
            cb.disabled = isPrimary;
        });
    }

    function clearGrid() {
        const container = document.querySelector('#magazine-grid');
        const items = container.querySelectorAll('.grid-item');
        items.forEach(el => el.remove());
        if (masonry) {
            masonry.reloadItems();
            masonry.layout();
        }
    }

    function sourceWebsiteUrl(info, article) {
        if (info && info.websiteUrl) {
            try {
                const url = new URL(info.websiteUrl);
                if (url.protocol === 'http:' || url.protocol === 'https:') return url.href;
                console.warn('Invalid source website URL:', info.websiteUrl);
            } catch (error) {
                console.warn('Invalid source website URL:', info.websiteUrl, error);
            }
        }
        try {
            return new URL(article.link).origin;
        } catch (error) {
            console.warn('Invalid source article URL:', article.link, error);
            return '#';
        }
    }

    function updateView() {
        if (pendingOperation) return;
        if (isBookmarksView) return;

        currentScope = document.getElementById('scopeFilter').value;
        displayedCount = 0;
        clearGrid();

        displayArticles();
        if (currentSourceFile !== 'data.json' && currentSourceName && statsData && statsData[currentSourceName]) {
            const info = displaySourceInfo(currentSourceName);
            const first = info && allArticles.find(article =>
                article.lang === info.lang && languageMatches(article.lang) && locationMatches(article.scope)
            );
            if (info && first) {
                setViewTitleAndRss(document.getElementById('current-view-title'), info.name, first.originalRssUrl, false, sourceWebsiteUrl(info, first));
                document.getElementById('current-view-description').innerText = getSourceDescriptionText(first);
                const logo = document.getElementById('feed-logo-container');
                if (logo) {
                    logo.replaceChildren();
                    logo.classList.toggle('dark-bg', !!first.isDarkLogo);
                    if (first.sourceLogo) {
                        const img = document.createElement('img');
                        img.src = first.sourceLogo;
                        img.alt = info.name;
                        logo.appendChild(img);
                    }
                }
            }
        }
        updateUITranslations();

        const activeView = document.getElementById('btn-az').classList.contains('active') ? 'az' : 'categories';
        showSidebarView(activeView);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function buildContentLanguageList() {
        const container = document.getElementById('content-language-list');
        if (!container) return;
        const uiLang = getPrimaryLanguage();
        const previousState = new Map(Array.from(container.querySelectorAll('input'), box => [box.value, box.checked]));
        container.textContent = '';

        Object.keys(translations).forEach(langCode => {
            const label = document.createElement('label');
            label.className = 'content-language-item';
            const checkbox = document.createElement('input');
            checkbox.type = 'checkbox';
            checkbox.className = 'content-language-checkbox';
            checkbox.value = langCode;
            checkbox.checked = previousState.has(langCode)
                ? previousState.get(langCode)
                : !selectedLanguages || selectedLanguages.includes(langCode);
            const name = document.createElement('span');
            name.textContent =
                (translations[uiLang] && translations[uiLang]['lang.' + langCode]) ||
                (translations['en'] && translations['en']['lang.' + langCode]) ||
                langCode;
            label.append(checkbox, name);
            container.appendChild(label);
        });
        syncPrimaryLanguageCheckbox();
    }

    function populateUiLangDropdown() {
        const uiLangFilter = document.getElementById('uiLangFilter');
        const uiLangSelect = document.getElementById('settings-ui-lang-select');

        const languageCodes = Object.keys(translations);
        const browserLang = (navigator.language || 'en').substring(0, 2);
        const storedLang = localStorage.getItem('primaryLanguage');
        const defaultLang = languageCodes.includes(storedLang) ? storedLang
            : languageCodes.includes(browserLang) ? browserLang : 'en';

        // Populate hidden filter (used by t()) with ALL available languages
        uiLangFilter.innerHTML = '';
        languageCodes.forEach(langCode => {
            const opt = document.createElement('option');
            opt.value = langCode;
            uiLangFilter.appendChild(opt);
        });
        uiLangFilter.value = defaultLang;

        // Populate settings panel dropdown with ALL available languages
        if (uiLangSelect) {
            uiLangSelect.innerHTML = '';
            languageCodes.forEach(langCode => {
                const opt = document.createElement('option');
                opt.value = langCode;
                opt.textContent =
                    (translations[langCode] && translations[langCode]['lang.' + langCode]) ||
                    (translations['en'] && translations['en']['lang.' + langCode]) ||
                    langCode;
                uiLangSelect.appendChild(opt);
            });
            uiLangSelect.value = defaultLang;
        }
    }

    // Updates UI wording for buttons, labels, etc
    function updateUITranslations() {
        document.getElementById('btn-categories').textContent = t('ui.categories');
        document.getElementById('btn-az').textContent = t('ui.az');

        const settingsBtn = document.getElementById('settings-btn');
        settingsBtn.setAttribute('aria-label', t('ui.settings'));
        settingsBtn.title = t('ui.settings');
        const introBtn = document.getElementById('intro-btn');
        introBtn.setAttribute('aria-label', t('ui.about_openmag', 'About Openmag'));
        introBtn.title = t('ui.about_openmag', 'About Openmag');
        renderIntro();
        const uiLangTitle = document.getElementById('settings-ui-lang-title');
        if (uiLangTitle) uiLangTitle.textContent = t('ui.primary_language').toUpperCase();
        const uiLangSelect = document.getElementById('settings-ui-lang-select');
        if (uiLangSelect) uiLangSelect.setAttribute('aria-label', t('ui.primary_language'));
        const contentLangTitle = document.getElementById('settings-content-lang-title');
        if (contentLangTitle) contentLangTitle.textContent = t('ui.content_languages').toUpperCase();
        buildContentLanguageList();
        const locationsTitle = document.getElementById('settings-locations-title');
        if (locationsTitle) locationsTitle.textContent = t('ui.locations').toUpperCase();

        const scopeLabelMap = {
            'settings-scope-all-label':     t('ui.all_regions'),
            'settings-scope-finland-label': t('reg.finland'),
            'settings-scope-nordic-label':  t('reg.nordic_baltic_countries'),
            'settings-scope-europe-label':  t('reg.europe'),
            'settings-scope-world-label':   t('reg.world')
        };
        Object.keys(scopeLabelMap).forEach(id => {
            const el = document.getElementById(id);
            if (el) el.textContent = scopeLabelMap[id];
        });

        const langNote = document.getElementById('settings-lang-note');
        if (langNote) langNote.textContent = t('ui.english_fallback_note');
        const applyBtn = document.getElementById('settings-apply-btn');
        if (applyBtn) applyBtn.textContent = t('ui.apply').toUpperCase();
        const resetBtn = document.getElementById('settings-reset-btn');
        if (resetBtn) resetBtn.textContent = t('ui.reset_filters').toUpperCase();

        const viewTitle = document.getElementById('current-view-title');
        if (viewTitle && currentSourceFile === 'data.json') {
            if (currentCategory === 'All') {
                viewTitle.textContent = t('ui.latest_news');
                const viewDesc = document.getElementById('current-view-description');
                if (viewDesc && !isBookmarksView) viewDesc.innerText = getLatestNewsDescription();
            } else {
                viewTitle.textContent = getTranslation('cat', currentCategory);
                const viewDesc = document.getElementById('current-view-description');
                if (viewDesc && !isBookmarksView) viewDesc.textContent = getTopicDescription(currentCategory);
            }
        }
        
        // Rebuild location tree with new language
        if (window.buildLocationTree) {
            window.buildLocationTree();
        }
        
        syncSourceControls();
    }

    async function init() {
        try {
            const res = await fetch('translations.json?v=' + Date.now());
            translations = await res.json();
            const keys = Object.keys(translations.en || Object.values(translations)[0] || {});
            topicOrder = new Map(keys.filter(key => key.startsWith('cat.') && !key.endsWith('_sub'))
                .map((key, index) => [key, index]));
        } catch (e) {
            console.warn("Translations are missing.");
        }

        // Load location hierarchy from Geos tab
        try {
            const res = await fetch('location-hierarchy.json?v=' + Date.now());
            locationHierarchy = await res.json();
        } catch (e) {
            console.warn("Location hierarchy is missing.");
        }

        selectedLocations = readStoredSelection('selectedLocations');
        selectedLanguages = readStoredSelection('selectedLanguages');

        populateUiLangDropdown();
        try {
            const stored = JSON.parse(localStorage.getItem('openmag_bundle_languages') || '{}');
            if (!stored || typeof stored !== 'object' || Array.isArray(stored)) throw new Error('Invalid bundle choices');
            bundleLanguageChoices = stored;
        } catch (error) {
            console.error('Error reading bundle language choices:', error);
        }
        const uiLangFilter = document.getElementById('uiLangFilter');

        try {
            sourcePreferences = window.createSourcePreferences(window.localStorage);
            sourcePreferences.reload();
        } catch (error) {
            sourcePreferences = null;
            console.error('Error reading source preferences:', error);
            window.alert(t('msg.source_preferences_load_error'));
        }
        window.addEventListener('storage', event => {
            if (!sourcePreferences || (event.key !== sourcePreferences.storageKey && event.key !== null)) return;
            try {
                sourcePreferences.reload();
            } catch (error) {
                console.error('Error reading source preferences:', error);
                window.alert(t('msg.source_preferences_load_error'));
                return;
            }
            refreshSourceSelection();
        });

        // Masonry init
        const container = document.querySelector('#magazine-grid');
        masonry = new Masonry(container, {
            itemSelector: '.grid-item',
            columnWidth: '.grid-sizer',
            percentPosition: true,
            gutter: 25,
            transitionDuration: '0.4s'
        });
        window.msnry = masonry;

        let previewFrame;
        const schedulePreviewLayout = () => {
            cancelAnimationFrame(previewFrame);
            previewFrame = requestAnimationFrame(() => {
                updateArticlePreviews(container.querySelectorAll('.grid-item'));
                masonry.layout();
            });
        };
        let gridWidth;
        const gridResizeObserver = new ResizeObserver(entries => {
            const width = entries[0].contentRect.width;
            if (width !== gridWidth) {
                gridWidth = width;
                schedulePreviewLayout();
            }
        });
        gridResizeObserver.observe(container);
        window.addEventListener('resize', schedulePreviewLayout);
        document.fonts.addEventListener('loadingdone', schedulePreviewLayout);

        setupTitleToggle();
        await initSidebar();
        await loadData('data.json', true);
        buildLocationTree();
        updateUITranslations();
        syncSettingsPanelFromFilters();

        // Event handlers
        const scopeFilter = document.getElementById('scopeFilter');
        scopeFilter.removeEventListener('change', updateView);
        scopeFilter.addEventListener('change', updateView);

        uiLangFilter.removeEventListener('change', updateUITranslations);
        uiLangFilter.addEventListener('change', updateUITranslations);

        // Also sync uiLangFilter when the settings panel select changes
        const uiLangSelectEl = document.getElementById('settings-ui-lang-select');
        if (uiLangSelectEl) {
            uiLangSelectEl.addEventListener('change', () => {
                uiLangFilter.value = uiLangSelectEl.value;
                localStorage.setItem('primaryLanguage', uiLangSelectEl.value);
                updateUITranslations();
            });
        }

        document.addEventListener('click', (e) => {
            for (const name of ['settings', 'intro']) {
                const panel = document.getElementById(`${name}-panel`);
                const btn = document.getElementById(`${name}-btn`);
                if (panel.classList.contains('open') && !panel.contains(e.target) && !btn.contains(e.target)) {
                    closeHeaderPanel(name);
                }
            }
        });

        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') {
                closeSettingsPanel();
                closeIntroPanel();
            }
        });

        // Infinite scroll observer
        if (scrollObserver) scrollObserver.disconnect();
        scrollObserver = new IntersectionObserver((entries) => {
            if (entries[0].isIntersecting && !isLoading && !isBookmarksView) displayArticles();
        }, { rootMargin: '400px' });
        scrollObserver.observe(document.querySelector('#scroll-sentinel'));
    }

    async function loadData(filePath, isInitial = false, forceRefresh = false) {
        const request = ++dataRequest;
        const category = currentCategory;
        isLoading = true;
        displayedCount = 0;
        const container = document.querySelector('#magazine-grid');
        const sentinel = document.querySelector('#scroll-sentinel');

        sentinel.innerText = t('msg.loading_news');
        container.classList.remove('loaded');
        clearGrid();

        try {
            if (filePath === 'data.json' && category === 'All' && mainFeedCache && !isInitial && !forceRefresh) {
                allArticles = mainFeedCache;
                console.log(t('msg.using_cached_feed'));
            } else {
                const controller = new AbortController();
                const timeoutId = setTimeout(() => controller.abort(), 15000);
                let data;
                try {
                    const files = filePath === 'data.json' && category !== 'All'
                        ? [...new Set(Object.entries(statsData || {}).filter(([key, info]) =>
                            key !== '__meta' && (info.category === category ||
                                (info.variants || []).some(variant => variant.category === category))
                        ).map(([, info]) => `sources/${info.file}`))]
                        : [filePath];
                    const results = await Promise.all(files.map(async file => {
                        const response = await fetch(file + '?v=' + Date.now(), {
                            cache: 'no-cache',
                            headers: { 'Cache-Control': 'no-cache' },
                            signal: controller.signal
                        });
                        if (!response.ok) throw new Error(`${file}: ${t('msg.the_server_responded_with_an_error')}`);
                        const articles = await response.json();
                        if (!Array.isArray(articles)) throw new Error(`${file}: ${t('msg.error_loading_news')}`);
                        return articles;
                    }));
                    data = results.flat();
                } finally {
                    clearTimeout(timeoutId);
                }

                if (request !== dataRequest) return false;
                allArticles = data;

                if (filePath === 'data.json' && category === 'All') {
                    mainFeedCache = allArticles;
                }
            }

            sentinel.innerText = "";
            displayArticles();
            return true;

        } catch (e) {
            if (request !== dataRequest) return false;
            console.error("Latausvirhe:", e);
            allArticles = [];
            sentinel.innerText = t('msg.error_loading_news');
            isLoading = false;
            return false;
        }
    }

    function createArticleCard(item) {
        const img = item.enforcedImage;
        const card = document.createElement('div');
        card.className = `grid-item ${!img ? 'no-image' : ''}`;

        const link = document.createElement('a');
        link.href = item.link || '#';
        link.target = '_blank';
        link.rel = 'noopener';

        if (img) {
            const image = document.createElement('img');
            image.dataset.originalSrc = img;
            let retried = false;
            const onImageLoad = () => {
                image.onerror = null;
                image.onload = null;
                if (masonry && typeof masonry.layout === 'function') masonry.layout();
            };
            image.src = `https://wsrv.nl/?url=${encodeURIComponent(img)}&w=800&q=80&output=png`;
            image.onerror = () => {
                image.onerror = null;
                image.onload = null;
                if (!retried) {
                    retried = true;
                    // Retry with basic parameters as fallback
                    image.onload = onImageLoad;
                    image.onerror = () => {
                        image.onerror = null;
                        image.onload = null;
                        image.remove();
                        card.classList.add('no-image');
                        if (masonry && typeof masonry.layout === 'function') masonry.layout();
                    };
                    image.src = `https://wsrv.nl/?url=${encodeURIComponent(img)}&w=800`;
                } else {
                    image.remove();
                    card.classList.add('no-image');
                    if (masonry && typeof masonry.layout === 'function') masonry.layout();
                }
            };
            image.onload = onImageLoad;
            link.appendChild(image);
        }

        const content = document.createElement('div');
        content.className = 'content';

        const category = document.createElement('span');
        category.className = 'category-label';
        // Translation: Text is translated, but logic uses item.sheetCategory
        category.textContent = getTranslation('cat', item.sheetCategory);

        category.onclick = (e) => {
            const rawCategory = item.sheetCategory || 'All';
            handleCategoryClick(e, rawCategory);
        };

        const h2 = document.createElement('h2');
        h2.textContent = item.title || '';

        const p = document.createElement('p');
        p.className = 'article-preview';
        p.dataset.previewText = getPreviewText(item);
        p.textContent = p.dataset.previewText;

        const meta = document.createElement('div');
        meta.className = 'meta-info';

        const src = document.createElement('span');
        src.className = 'source-trigger';
        src.textContent = `${item.sourceTitle || t('ui.general')}${item.creator ? ' | ' + item.creator : ''}`;
        src.onclick = (e) => { e.stopPropagation(); handleSourceClick(e, sourceKey(item)); };

        const dateSpan = document.createElement('span');
        if (item.pubDate) {
            const uiLang = document.getElementById('uiLangFilter').value;
            const localeMap = { fi: 'fi-FI', en: 'en-GB', sv: 'sv-SE', et: 'et-EE', de: 'de-DE', fr: 'fr-FR' };
            const locale = localeMap[uiLang] || 'en-GB';
            const d = new Date(item.pubDate);
            const now = new Date();
            const isToday = d.toLocaleDateString(locale) === now.toLocaleDateString(locale);
            const timeStr = d.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
            const dateStr = d.toLocaleDateString(locale);
            const todayLabel = t('ui.today');
            dateSpan.textContent = isToday ? `${timeStr} · ${todayLabel}` : `${timeStr} · ${dateStr}`;
            dateSpan.title = d.toLocaleString(locale);
        }

        // Create wrapper div for toggle and date (right side on normal display, row 1 on narrow)
        const metaRightBlock = document.createElement('div');
        metaRightBlock.className = 'meta-info-right-block';
        
        // Add visibility toggle dot
        if (item.sourceTitle) {
            const preferenceKey = sourceKey(item);
            const visToggle = document.createElement('button');
            visToggle.className = 'card-visibility-toggle';
            visToggle.dataset.preferenceSource = preferenceKey;
            visToggle.dataset.source = item.sourceTitle;
            visToggle.type = 'button';
            
            const dot = document.createElement('div');
            dot.className = 'visibility-dot';
            visToggle.appendChild(dot);
            
            const handleToggle = () => {
                if (!sourcePreferences) return;
                
                const isEnabled = sourcePreferences.isEnabled(preferenceKey);
                try {
                    sourcePreferences.setEnabled([preferenceKey], !isEnabled);
                } catch (error) {
                    console.error('Error saving source preferences:', error);
                    syncSourceControls();
                    window.alert(t('msg.source_preferences_save_error'));
                    return;
                }
                refreshSourceSelection();
            };
            
            visToggle.addEventListener('click', (e) => {
                e.preventDefault();
                e.stopPropagation();
                
                // On touch devices, show confirmation instead of immediately toggling
                if (isTouchDevice()) {
                    showTouchConfirmation(visToggle, item.sourceTitle, false, handleToggle);
                } else {
                    handleToggle();
                }
            });
            
            // Keyboard accessibility: Enter and Space (always immediate, no confirmation)
            visToggle.addEventListener('keydown', (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    e.stopPropagation();
                    handleToggle();
                }
            });
            
            const isEnabled = sourcePreferences && sourcePreferences.isEnabled(preferenceKey);
            const label = isEnabled 
                ? t('ui.display_source') 
                : t('ui.hide_source');
            visToggle.setAttribute('aria-label', label);
            visToggle.setAttribute('data-visible', isEnabled ? 'true' : 'false');
            
            metaRightBlock.appendChild(visToggle);
        }
        
        metaRightBlock.appendChild(dateSpan);
        
        meta.appendChild(src);
        meta.appendChild(metaRightBlock);

        content.appendChild(category);
        content.appendChild(h2);
        content.appendChild(p);
        content.appendChild(meta);

        link.appendChild(content);
        card.appendChild(link);

        // --- BOOKMARK BUTTON (upper right corner) ---
        const bookmarkBtn = document.createElement('button');
        bookmarkBtn.className = 'bookmark-btn';
        bookmarkBtn.setAttribute('data-link', item.link);
        
        // Set initial state
        const updateButtonState = () => {
            const isBookmarked = window.BookmarkManager && window.BookmarkManager.isBookmarked(item.link);
            bookmarkBtn.textContent = isBookmarked ? '★' : '☆';
            bookmarkBtn.setAttribute('aria-pressed', isBookmarked);
        };
        
        updateButtonState();
        
        // Handle bookmark click
        bookmarkBtn.addEventListener('click', (e) => {
            e.preventDefault();
            e.stopPropagation();
            
            if (!window.BookmarkManager) return;
            
            if (window.BookmarkManager.isBookmarked(item.link)) {
                window.BookmarkManager.remove(item.link);
            } else {
                window.BookmarkManager.add(item);
            }
            updateButtonState();
        });
        
        card.appendChild(bookmarkBtn);
        // --- END BOOKMARK BUTTON ---

        return card;
    }

    function setViewTitleAndRss(viewTitleEl, title, rssLink, isMainFeed, siteUrl) {
        if (!viewTitleEl) return;

        // 1. Clear element safely without innerHTML
        while (viewTitleEl.firstChild) {
            viewTitleEl.removeChild(viewTitleEl.firstChild);
        }

        // Translation: If main view, use translated "Latest news"
        const displayTitle = isMainFeed ? t('ui.latest_news') : decodeHtml(title);

        if (isMainFeed) {
            // Main view only shows text. textContent is 100% immune to XSS attacks
            viewTitleEl.textContent = displayTitle;
            return;
        } else {
            // Add title link
            const a = document.createElement('a');
            a.href = siteUrl || '#';
            a.target = '_blank';
            a.rel = 'noopener';
            a.className = 'title-link';
            a.textContent = displayTitle;
            viewTitleEl.appendChild(a);

            // Add RSS icon ONLY when in source view
            if (rssLink && rssLink !== 'data.json') {
                const rssA = document.createElement('a');
                rssA.href = rssLink;
                rssA.target = '_blank';
                rssA.rel = 'noopener';
                rssA.className = 'rss-link';
                rssA.title = 'RSS';

                // SVG-ikoni luodaan DOM-metodeilla innerHTML:n sijaan
                const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
                svg.setAttribute('viewBox', '0 0 24 24');
                svg.setAttribute('fill', 'currentColor');
                const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
                path.setAttribute('d', 'M6.18,15.64A2.18,2.18,0,0,1,8.36,17.82c0,1.21-.98,2.18-2.18,2.18A2.18,2.18,0,0,1,4,17.82,2.18,2.18,0,0,1,6.18,15.64M4,4.44A15.56,15.56,0,0,1,19.56,20h-2.83A12.73,12.73,0,0,0,4,7.27Zm0,5.66a9.9,9.9,0,0,1,9.9,9.9H11.07A7.07,7.07,0,0,0,4,12.93Z');
                svg.appendChild(path);
                rssA.appendChild(svg);

                viewTitleEl.appendChild(rssA);
            }
        }
    }

    function displayArticles() {
        if (!Array.isArray(allArticles)) return;

        const filtered = allArticles.filter(art => {
            const langMatch = languageMatches(art.lang);
            const scopeMatch = locationMatches(art.scope);
            const catMatch = (currentCategory === 'All') || (art.sheetCategory === currentCategory);
            const key = sourceKey(art);
            const sourceMatch = currentSourceFile !== 'data.json' || !sourcePreferences || sourcePreferences.isEnabled(key);
            const info = statsData && statsData[key];
            const bundleMatch = !info || !info.variants || !info.variants.length || art.lang === bundleSelection(key);
            return langMatch && scopeMatch && catMatch && sourceMatch && bundleMatch;
        });

        filtered.sort((a, b) => {
            const da = a.pubDate ? new Date(a.pubDate).getTime() : 0;
            const db = b.pubDate ? new Date(b.pubDate).getTime() : 0;
            return db - da;
        });
        const seenLinks = new Set();
        const visible = currentSourceFile === 'data.json' ? filtered.filter(art => {
            if (!art.link) return true;
            const link = art.link.split('#')[0].trim();
            if (seenLinks.has(link)) return false;
            seenLinks.add(link);
            return true;
        }) : filtered;
        const slice = visible.slice(displayedCount, displayedCount + PAGE_SIZE);
        const sentinel = document.querySelector('#scroll-sentinel');

        if (slice.length === 0 && displayedCount === 0) {
            const isFiltered = selectedLanguages !== null || selectedLocations !== null;

            while (sentinel.firstChild) { sentinel.removeChild(sentinel.firstChild); }
            const hiddenBySource = currentSourceFile === 'data.json' && sourcePreferences &&
                allArticles.some(art => !sourcePreferences.isEnabled(sourceKey(art)) &&
                    languageMatches(art.lang) &&
                    locationMatches(art.scope) &&
                    (currentCategory === 'All' || art.sheetCategory === currentCategory));
            if (hiddenBySource) {
                sentinel.textContent = t('msg.no_enabled_source_news');
            } else if (isFiltered) {
                const msgDiv = document.createElement('div');
                msgDiv.className = 'filter-message';
                const msgP = document.createElement('p');
                msgP.textContent = t('msg.no_news_found_with_the_selected_filters');
                const resetBtn = document.createElement('button');
                resetBtn.textContent = t('ui.reset_filters');
                resetBtn.onclick = resetFilters;
                msgDiv.appendChild(msgP);
                msgDiv.appendChild(resetBtn);
                sentinel.appendChild(msgDiv);
            } else {
                sentinel.textContent = t('msg._nothing_new_here_right_now_');
            }

            isLoading = false;
            return;
        }

        if (slice.length === 0) {
            sentinel.innerText = t('msg._you_are_up_to_date_');
            isLoading = false;
            return;
        }

        sentinel.innerText = t('msg.loading_more');
        const container = document.querySelector('#magazine-grid');
        const newElements = [];

        slice.forEach(item => {
            const card = createArticleCard(item);
            container.appendChild(card);
            newElements.push(card);
        });

        displayedCount += slice.length;

        imagesLoaded(container, () => {
            updateArticlePreviews(newElements);
            if (masonry && typeof masonry.appended === 'function') {
                masonry.appended(newElements);
            }
            if (masonry && typeof masonry.layout === 'function') {
                masonry.layout();
            }
            container.classList.add('loaded');
            isLoading = false;
        });
    }


    async function initSidebar() {
        const list = document.getElementById('source-list');
        if (!list) return;

        if (!statsData) {
            try {
                const response = await fetch('stats.json?v=' + Date.now(), { cache: 'no-store' });
                statsData = await response.json();
                if (sourcePreferences) {
                    const migrated = JSON.parse(localStorage.getItem('openmag_bundle_preferences_migrated') || '[]');
                    if (!Array.isArray(migrated) || migrated.some(key => typeof key !== 'string')) {
                        throw new Error('Invalid migrated bundle preferences');
                    }
                    const bundles = Object.entries(statsData)
                        .filter(([key, info]) => key.startsWith('bundle:') &&
                            !migrated.includes(key) && Array.isArray(info.variants))
                        .map(([key, info]) => ({ key, names: info.variants.map(variant => variant.name) }));
                    if (bundles.length) {
                        sourcePreferences.migrateBundles(bundles);
                        localStorage.setItem('openmag_bundle_preferences_migrated',
                            JSON.stringify([...migrated, ...bundles.map(bundle => bundle.key)]));
                    }
                }
            } catch (e) {
                console.error("Sidebar failed", e);
                return;
            }
        }
        const activeView = document.getElementById('btn-az').classList.contains('active') ? 'az' : 'categories';
        showSidebarView(activeView);
    }

    function renderCategoryView(list) {
        list.innerHTML = '';

        if (!statsData) return;

        const mainItem = document.createElement('div');
        mainItem.className = 'source-item active';
        const mainName = document.createElement('div');
        mainName.className = 'source-item-name';
        mainName.textContent = t('ui.latest_news');
        mainItem.appendChild(mainName);
        mainItem.appendChild(createVisibilityToggle(null, false, true));
        mainItem.onclick = (e) => {
            if (e.target.closest('.visibility-toggle')) return;
            changeSource('data.json', t('ui.latest_news'), e.currentTarget);
        };
        list.appendChild(mainItem);

        const cats = {};
        Object.keys(statsData).forEach(name => {
            if (name === "__meta") return;

            const info = displaySourceInfo(name);
            if (!info) return;
            const langMatch = languageMatches(info.lang);
            const locationMatch = locationMatches(info.scope);

            if (!langMatch || !locationMatch) return;

            const cat = info.category || "General";
            if (!cats[cat]) cats[cat] = [];
            cats[cat].push({ ...info, key: name });
        });

        Object.keys(cats).sort(compareTopics).forEach(catName => {
            const group = document.createElement('div');
            group.className = 'category-group';

            const header = document.createElement('div');
            header.className = 'category-header';
            
            const headerTitle = document.createElement('div');
            headerTitle.textContent = getTranslation('cat', catName);
            header.appendChild(headerTitle);
            header.appendChild(createVisibilityToggle(catName, true));

            const submenu = document.createElement('div');
            submenu.className = 'source-submenu';

            header.onclick = (e) => {
                if (e.target.closest('.visibility-toggle')) return;
                const wasOpen = group.classList.contains('open');
                document.querySelectorAll('.category-group').forEach(g => g.classList.remove('open'));
                if (!wasOpen) group.classList.add('open');
                filterByCategory(catName);
            };

            cats[catName].sort((a,b) => a.name.localeCompare(b.name, 'fi')).forEach(src => {
                const item = document.createElement('div');
                item.className = 'source-item';

                const nameDiv = document.createElement('div');
                nameDiv.className = 'source-item-name';
                nameDiv.textContent = src.name;
                item.appendChild(nameDiv);
                
                item.appendChild(createVisibilityToggle(src.key));

                item.onclick = (e) => {
                    if (e.target.closest('.visibility-toggle')) return;
                    e.stopPropagation();
                    changeSource(`sources/${src.file}`, src.name, item, src.key);
                };
                submenu.appendChild(item);
            });

            group.appendChild(header);
            group.appendChild(submenu);
            list.appendChild(group);
        });
    }

    function renderAZView(list) {
        list.innerHTML = '';

        if (!statsData) return;

        const mainItem = document.createElement('div');
        mainItem.className = 'source-item';
        const mainName = document.createElement('div');
        mainName.className = 'source-item-name';
        mainName.textContent = t('ui.latest_news');
        mainItem.appendChild(mainName);
        mainItem.appendChild(createVisibilityToggle(null, false, true));
        mainItem.onclick = (e) => {
            if (e.target.closest('.visibility-toggle')) return;
            changeSource('data.json', t('ui.latest_news'), e.currentTarget);
        };
        list.appendChild(mainItem);

        const sortedSources = Object.keys(statsData)
            .filter(key => {
                if (key === "__meta") return false;

                const info = displaySourceInfo(key);
                if (!info) return false;
                const langMatch = languageMatches(info.lang);
                const scopeMatch = locationMatches(info.scope);

                return langMatch && scopeMatch;
            })
            .sort((a, b) => displaySourceInfo(a).name.localeCompare(displaySourceInfo(b).name, 'fi'));

        sortedSources.forEach(sourceName => {
            const info = displaySourceInfo(sourceName);
            const item = document.createElement('div');
            item.className = 'source-item';

            const nameDiv = document.createElement('div');
            nameDiv.className = 'source-item-name';
            nameDiv.textContent = info.name;
            item.appendChild(nameDiv);

            item.appendChild(createVisibilityToggle(sourceName));
            item.onclick = (e) => {
                if (e.target.closest('.visibility-toggle')) return;
                changeSource(`sources/${info.file}`, info.name, item, sourceName);
            };

            list.appendChild(item);
        });
    }

    function showSidebarView(view) {
        const wasBookmarksView = isBookmarksView;
        isBookmarksView = false;

        const bookmarksBtn = document.getElementById('btn-bookmarks');
        if (bookmarksBtn) bookmarksBtn.classList.remove('active');

        const list = document.getElementById('source-list');
        const btnCat = document.getElementById('btn-categories');
        const btnAz = document.getElementById('btn-az');

        if (view === 'az') {
            btnAz.classList.add('active');
            btnCat.classList.remove('active');
            renderAZView(list);
        } else {
            btnCat.classList.add('active');
            btnAz.classList.remove('active');
            renderCategoryView(list);
        }
        syncSourceControls();

        // If we were in bookmarks view, reload articles for the current source
        if (wasBookmarksView) {
            currentSourceFile = 'data.json';
            currentSourceName = null;
            currentCategory = 'All';
            const viewTitle = document.getElementById('current-view-title');
            const viewDesc = document.getElementById('current-view-description');
            const logoCont = document.getElementById('feed-logo-container');
            if (viewTitle) viewTitle.textContent = t('ui.latest_news');
            if (viewDesc) viewDesc.innerText = getLatestNewsDescription();
            if (logoCont) { 
                logoCont.innerHTML = '';
                logoCont.classList.add('no-logo-display');
                logoCont.classList.remove('logo-display-flex');
            }
            loadData('data.json');
            window.scrollTo({ top: 0, behavior: 'smooth' });
        }
    }

    async function changeSource(file, title, el, sourceId = title) {
        if (pendingOperation) return;
        pendingOperation = true;
        try {
            const viewTitle = document.getElementById('current-view-title');
            const viewDesc = document.getElementById('current-view-description');
            const logoCont = document.getElementById('feed-logo-container');

            const isMainFeed = (file === 'data.json');
            const displayTitle = isMainFeed ? t('ui.latest_news') : title;

            currentSourceFile = file;
            currentSourceName = isMainFeed ? null : sourceId;
            if (viewTitle) viewTitle.textContent = displayTitle;
            if (viewDesc) viewDesc.innerText = t('msg.loading_news');

            if (logoCont) {
                if (isMainFeed) {
                    logoCont.classList.add('no-logo-display');
                    logoCont.classList.remove('logo-display-flex');
                } else {
                    logoCont.classList.remove('no-logo-display');
                    logoCont.classList.add('logo-display-flex');
                }
                logoCont.innerHTML = "";
                logoCont.classList.remove('dark-bg');
            }

            currentCategory = 'All';
            displayedCount = 0;

            if (!isMainFeed) {
                mainFeedCache = null;
            }

            document.querySelectorAll('.source-item').forEach(i => i.classList.remove('active'));

            if (el) {
                el.classList.add('active');
            } else if (isMainFeed) {
                document.querySelectorAll('.source-item').forEach(i => {
                    if (i.textContent.includes(t('ui.latest_news'))) i.classList.add('active');
                });
            }

            if (!await loadData(file)) return;

            if (Array.isArray(allArticles) && allArticles.length > 0) {
                const info = !isMainFeed && currentSourceName && statsData && statsData[currentSourceName]
                    ? displaySourceInfo(currentSourceName) : null;
                const first = info ? allArticles.find(article => article.lang === info.lang &&
                    languageMatches(article.lang) && locationMatches(article.scope)) : allArticles[0];
                if (!first) return;
                const rssLink = first.originalRssUrl || (isMainFeed ? 'data.json' : file);

                if (!isMainFeed && logoCont) {
                    if (first.isDarkLogo) logoCont.classList.add('dark-bg');
                    if (first.sourceLogo) {
                        const img = document.createElement('img');
                        img.src = first.sourceLogo;
                        img.alt = title;
                        logoCont.appendChild(img);
                    }
                }

                setViewTitleAndRss(viewTitle, title, rssLink, isMainFeed,
                    isMainFeed ? null : sourceWebsiteUrl(info, first));

                if (viewDesc) {
                    if (isMainFeed) {
                        viewDesc.innerText = getLatestNewsDescription();
                    } else {
                        viewDesc.innerText = getSourceDescriptionText(first);
                    }
                }
            }

            if (window.innerWidth <= 650) {
                const sidebar = document.getElementById('source-sidebar');
                const overlay = document.getElementById('sidebar-overlay');
                if (sidebar) sidebar.classList.remove('open');
                if (overlay) overlay.classList.remove('active');
            }

            window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (e) {
            console.error("Error in changeSource:", e);
            const viewDesc = document.getElementById('current-view-description');
            if (viewDesc) viewDesc.innerText = t('msg.error_loading_news');
        } finally {
            pendingOperation = false;
        }
    }

    function filterByCategory(catName) {
        isBookmarksView = false;
        const bookmarksBtn = document.getElementById('btn-bookmarks');
        if (bookmarksBtn) bookmarksBtn.classList.remove('active');

        currentCategory = catName;
        currentSourceFile = 'data.json';
        currentSourceName = null;
        const viewTitle = document.getElementById('current-view-title');
        const viewDesc = document.getElementById('current-view-description');
        const logoCont = document.getElementById('feed-logo-container');

        // Translation: Show translated name, but logic uses catName
        if (viewTitle) viewTitle.innerText = getTranslation('cat', catName);

        if (viewDesc) viewDesc.textContent = getTopicDescription(catName);
        if (logoCont) {
            logoCont.innerHTML = "";
            logoCont.classList.add('no-logo-display');
            logoCont.classList.remove('logo-display-flex');
        }

        displayedCount = 0;
        document.querySelectorAll('.source-item').forEach(i => i.classList.remove('active'));
        mainFeedCache = null;
        loadData('data.json');

        if (window.innerWidth <= 650) {
            const sidebar = document.getElementById('source-sidebar');
            const overlay = document.getElementById('sidebar-overlay');
            if (sidebar) sidebar.classList.remove('open');
            if (overlay) overlay.classList.remove('active');
        }
    }

    function handleCategoryClick(event, catName) {
        event.preventDefault();
        event.stopPropagation();
        filterByCategory(catName);
    }

    async function handleSourceClick(event, sourceName) {
        event.preventDefault();
        event.stopPropagation();
        isBookmarksView = false;
        const bookmarksBtn = document.getElementById('btn-bookmarks');
        if (bookmarksBtn) bookmarksBtn.classList.remove('active');
        if (statsData && statsData[sourceName]) {
            const info = displaySourceInfo(sourceName);
            if (info) changeSource(`sources/${info.file}`, info.name, null, sourceName);
        }
    }

    function toggleSidebar() {
        const sidebar = document.getElementById('source-sidebar');
        const overlay = document.getElementById('sidebar-overlay');
        if (window.innerWidth <= 650) {
            sidebar.classList.toggle('open');
            overlay?.classList.toggle('active');
        } else {
            sidebar.classList.toggle('closed');
            setTimeout(() => masonry.layout(), 450);
        }
    }

    function closeSidebar() {
        const sidebar = document.getElementById('source-sidebar');
        const overlay = document.getElementById('sidebar-overlay');
        if (window.innerWidth <= 650) {
            sidebar.classList.remove('open');
            overlay?.classList.remove('active');
        }
    }

    // --- BOOKMARKS VIEW ---

    function showBookmarksView() {
        dataRequest++;
        isBookmarksView = true;
        const btn = document.getElementById('btn-bookmarks');
        const btnCategories = document.getElementById('btn-categories');
        const btnAz = document.getElementById('btn-az');
        btnCategories.classList.remove('active');
        btnAz.classList.remove('active');
        btn.classList.add('active');

        // Update view header
        const viewTitle = document.getElementById('current-view-title');
        const viewDesc = document.getElementById('current-view-description');
        const logoCont = document.getElementById('feed-logo-container');
        if (viewTitle) {
            viewTitle.textContent = t('ui.bookmarks') || 'Bookmarks';

            const csvA = document.createElement('a');
            csvA.href = '#';
            csvA.className = 'rss-link';
            csvA.title = 'Export bookmarks as CSV';
            csvA.setAttribute('aria-label', 'Export bookmarks as CSV');
            csvA.onclick = function() { window.BookmarkManager.exportCsv(); return false; };

            const csvSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            csvSvg.setAttribute('viewBox', '0 0 24 24');
            csvSvg.setAttribute('fill', 'currentColor');
            const csvPath = document.createElementNS('http://www.w3.org/2000/svg', 'path');
            csvPath.setAttribute('d', 'M5,20H19V18H5M19,9H15V3H9V9H5L12,16L19,9Z');
            csvSvg.appendChild(csvPath);
            csvA.appendChild(csvSvg);
            viewTitle.appendChild(csvA);
        }
        if (viewDesc) viewDesc.textContent = '';
        if (logoCont) { 
            logoCont.innerHTML = '';
            logoCont.classList.add('no-logo-display');
            logoCont.classList.remove('logo-display-flex');
        }

        const bookmarks = window.BookmarkManager ? window.BookmarkManager.getAll() : [];
        const container = document.querySelector('#magazine-grid');
        const sentinel = document.querySelector('#scroll-sentinel');

        clearGrid();
        container.classList.remove('loaded');
        if (sentinel) sentinel.textContent = '';

        if (bookmarks.length === 0) {
            if (sentinel) sentinel.textContent = t('msg.no_bookmarks') || 'No bookmarks yet. Click \u2606 on articles to bookmark them.';
            const list = document.getElementById('source-list');
            if (list) list.innerHTML = '';
            container.classList.add('loaded');
            return;
        }

        const newElements = [];
        bookmarks.forEach(bm => {
            const card = createArticleCard(bm);
            container.appendChild(card);
            newElements.push(card);
        });

        imagesLoaded(container, () => {
            updateArticlePreviews(newElements);
            if (masonry) {
                masonry.appended(newElements);
                masonry.layout();
            }
            container.classList.add('loaded');
        });

        buildBookmarksSidebar(bookmarks);
    }

    function buildBookmarksSidebar(bookmarks) {
        const list = document.getElementById('source-list');
        list.innerHTML = '';

        // "All items" top-level link
        const allItem = document.createElement('div');
        allItem.className = 'source-item active';
        allItem.id = 'bookmark-all-item';
        allItem.textContent = t('ui.all_items') || 'All items';
        allItem.onclick = () => {
            showBookmarksView();
        };
        list.appendChild(allItem);

        // Group bookmarks by category
        const byCategory = {};
        bookmarks.forEach(bm => {
            const cat = bm.sheetCategory || 'Uncategorized';
            if (!byCategory[cat]) byCategory[cat] = [];
            byCategory[cat].push(bm);
        });

        Object.keys(byCategory).sort(compareTopics).forEach(category => {
            const group = document.createElement('div');
            group.className = 'category-group';

            const header = document.createElement('div');
            header.className = 'category-header';
            header.textContent = getTranslation('cat', category);
            header.onclick = () => {
                group.classList.toggle('open');
                filterBookmarksByCategory(category);
                // Update active state
                const allItemEl = document.getElementById('bookmark-all-item');
                if (allItemEl) allItemEl.classList.remove('active');
                list.querySelectorAll('.category-header').forEach(h => h.classList.remove('active'));
                header.classList.add('active');
            };
            group.appendChild(header);

            const submenu = document.createElement('div');
            submenu.className = 'source-submenu';

            const sources = new Set();
            byCategory[category].forEach(bm => sources.add(bm.sourceTitle || 'Unknown'));

            Array.from(sources).sort().forEach(source => {
                const count = byCategory[category].filter(b => b.sourceTitle === source).length;
                const item = document.createElement('div');
                item.className = 'source-item';
                item.textContent = source;
                const countSpan = document.createElement('span');
                countSpan.textContent = count;
                item.appendChild(countSpan);
                item.onclick = (e) => { e.stopPropagation(); filterBookmarksBySource(source, category); };
                submenu.appendChild(item);
            });

            group.appendChild(submenu);
            group.classList.add('open');
            list.appendChild(group);
        });
    }

    function filterBookmarksBySource(source, category) {
        const bookmarks = window.BookmarkManager ? window.BookmarkManager.getAll() : [];
        const filtered = bookmarks.filter(b =>
            b.sourceTitle === source && b.sheetCategory === category
        );

        const container = document.querySelector('#magazine-grid');
        clearGrid();
        container.classList.remove('loaded');

        const newElements = [];
        filtered.forEach(bm => {
            const card = createArticleCard(bm);
            container.appendChild(card);
            newElements.push(card);
        });

        imagesLoaded(container, () => {
            updateArticlePreviews(newElements);
            if (masonry) {
                masonry.appended(newElements);
                masonry.layout();
            }
            container.classList.add('loaded');
        });
    }

    function filterBookmarksByCategory(category) {
        const bookmarks = window.BookmarkManager ? window.BookmarkManager.getAll() : [];
        const filtered = category === 'All'
            ? bookmarks
            : bookmarks.filter(b => (b.sheetCategory || 'Uncategorized') === category);

        const container = document.querySelector('#magazine-grid');
        clearGrid();
        container.classList.remove('loaded');

        const newElements = [];
        filtered.forEach(bm => {
            const card = createArticleCard(bm);
            container.appendChild(card);
            newElements.push(card);
        });

        imagesLoaded(container, () => {
            updateArticlePreviews(newElements);
            if (masonry) {
                masonry.appended(newElements);
                masonry.layout();
            }
            container.classList.add('loaded');
        });
    }

    // Helper function to map location names to translation keys
    function getLocationTranslationKey(locationName) {
        const keyMap = {
            "World": "reg.world",
            "Europe": "reg.europe",
            "Finland": "reg.finland",
            "Sweden": "reg.sweden",
            "Denmark": "reg.denmark",
            "Norway": "reg.norway",
            "Estonia": "reg.estonia",
            "Latvia": "reg.latvia",
            "Lithuania": "reg.lithuania",
            "Poland": "reg.poland",
            "Nordic + Baltic countries": "reg.nordic_baltic_countries",
            "Germany": "reg.germany",
            "France": "reg.france",
            "Italy": "reg.italy",
            "Netherlands": "reg.netherlands",
            "Belgium": "reg.belgium",
            "Austria": "reg.austria",
            "Czechia": "reg.czechia",
            "Hungary": "reg.hungary",
            "Switzerland": "reg.switzerland",
            "UK": "reg.uk",
            "United States": "reg.united_states",
            "Americas": "reg.americas",
            "Africa": "reg.africa",
            "Asia & Australia": "reg.asia_australia",
            "Middle East & Arab world": "reg.middle_east_arab_world"
        };
        return keyMap[locationName] || null;
    }

    // Get translated display name for a location
    function getLocationDisplayName(locationName) {
        const key = getLocationTranslationKey(locationName);
        return key ? t(key) : locationName;
    }

    // Build the location tree UI from hierarchy
    function buildLocationTree() {
        const container = document.getElementById('location-tree');
        if (!container || !locationHierarchy || Object.keys(locationHierarchy).length === 0) {
            console.warn("Location hierarchy not available");
            return;
        }

        const checkedLocations = getSelectedLocations();
        const collapsedLocations = Array.from(container.querySelectorAll('.location-children.hidden'))
            .map(children => children.dataset.parent);

        // Find root nodes (no parent)
        const roots = Object.entries(locationHierarchy)
            .filter(([_, data]) => !data.parent)
            .map(([name, _]) => name);

        let html = '';
        
        function buildNode(locationName, level = 0, parentName = null) {
            const node = locationHierarchy[locationName];
            if (!node || node.parent !== parentName) return '';

            const hasChildren = node.children && node.children.length > 0;
            const displayName = getLocationDisplayName(locationName);
            const nodeId = `loc-${locationName.replace(/\s+/g, '-').toLowerCase()}`;
            
            let nodeHtml = `
                <div class="location-item location-level-${level}" data-location="${locationName}">
                    <input type="checkbox" id="${nodeId}" class="location-checkbox" value="${locationName}">
                    <label for="${nodeId}" class="location-label">
                        <span class="location-name">${displayName}</span>
                    </label>`;
            
            if (hasChildren) {
                nodeHtml += `<button type="button" class="location-expand" data-parent="${nodeId}" aria-label="${displayName}" aria-expanded="true">▼</button>`;
                nodeHtml += `</div>`;
                
                // Add children in a wrapper
                nodeHtml += `<div class="location-children" data-parent="${nodeId}">`;
                node.children.forEach(child => {
                    nodeHtml += buildNode(child, level + 1, locationName);
                });
                nodeHtml += `</div>`;
            } else {
                nodeHtml += `</div>`;
            }
            
            return nodeHtml;
        }

        roots.forEach(root => {
            html += buildNode(root, 0);
        });

        container.innerHTML = html;
        container.querySelectorAll('.location-checkbox').forEach(checkbox => {
            checkbox.checked = checkedLocations.includes(checkbox.value);
        });
        container.querySelectorAll('.location-children').forEach(children => {
            if (collapsedLocations.includes(children.dataset.parent)) {
                children.classList.add('hidden');
                const arrow = container.querySelector(`.location-expand[data-parent="${children.dataset.parent}"]`);
                arrow.textContent = '▶';
                arrow.setAttribute('aria-expanded', 'false');
            }
        });
        attachLocationTreeListeners();
    }

    // Attach event listeners to location tree
    function attachLocationTreeListeners() {
        // Expand/collapse arrows
        document.querySelectorAll('.location-expand').forEach(arrow => {
            arrow.addEventListener('click', (e) => {
                e.stopPropagation();
                const childrenContainer = document.querySelector(`.location-children[data-parent="${arrow.dataset.parent}"]`);
                if (childrenContainer) {
                    const collapsed = childrenContainer.classList.toggle('hidden');
                    arrow.textContent = collapsed ? '▶' : '▼';
                    arrow.setAttribute('aria-expanded', String(!collapsed));
                }
            });
        });

        // Checkbox cascading
        document.querySelectorAll('.location-checkbox').forEach(checkbox => {
            checkbox.addEventListener('change', (e) => {
                const childrenContainer = document.querySelector(`.location-children[data-parent="loc-${e.target.value.replace(/\s+/g, '-').toLowerCase()}"]`);
                if (childrenContainer) {
                    childrenContainer.querySelectorAll('.location-checkbox').forEach(child => {
                        child.checked = e.target.checked;
                    });
                }
            });
        });
    }

    // Get all selected locations
    function getSelectedLocations() {
        const checked = document.querySelectorAll('.location-checkbox:checked');
        return Array.from(checked).map(cb => cb.value);
    }

    // Expose functions needed from HTML attributes

    window.toggleSidebar = toggleSidebar;
    window.closeSidebar = closeSidebar;
    window.showSidebarView = showSidebarView;
    window.showBookmarksView = showBookmarksView;
    window.resetFilters = resetFilters;
    window.toggleSettingsPanel = toggleSettingsPanel;
    window.closeSettingsPanel = closeSettingsPanel;
    window.toggleIntroPanel = toggleIntroPanel;
    window.closeIntroPanel = closeIntroPanel;
    window.applySettingsPanel = applySettingsPanel;
    window.resetFiltersFromPanel = resetFiltersFromPanel;
    window.buildLocationTree = buildLocationTree;
    window.getSelectedLocations = getSelectedLocations;

    init();
})();
