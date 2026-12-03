# Openmag
Read the mag at https://okffi.github.io/Openmag/

Use the gear icon to open settings and the information icon to read the
introduction. Close either panel with its close button, Escape, or a click
outside it; opening one also closes the other.
The introduction uses `ui.welcome` and `ui.openmag_intro` from the translation
sheet. Separate paragraphs in the intro with a blank line.

Topic order follows the order of `cat.*` title rows in the translation sheet;
keep each `cat.*_sub` subtitle row beside its title. Topics without a matching
title row appear afterward alphabetically. Changes take effect after the news
updater runs. A topic view displays its subtitle, falling back to English when
needed.

## Source selection

Use the controls beside sources in the sidebar, on article cards, or on a
source page to include or exclude sources from the latest-news and topic feeds.
Language versions of a source share one sidebar row and one visibility choice.
The checkbox beside a topic changes every source in that topic, including sources
hidden by language or region filters. A mixed checkbox means some sources are
enabled; selecting it enables all of them.

Selections are stored only in this browser on this device. Sources are enabled
by default, including new sources; clearing site storage removes the selection.
Source pages still preview articles from disabled sources, and bookmarks remain
visible. Resetting language or region filters does not reset source selections.
Latest news and topic views show a shared article link once, after applying
source, language and location filters. Individual source pages retain the
articles from each feed.

## Location selection

Select locations in Settings and choose Apply to filter articles and sidebar
sources. Selecting a region also selects its descendants; individual locations
can then be changed independently. A regional selection includes sources
tagged with that region, not just its countries. With no locations selected,
all locations are shown. Location selections are saved in this browser.

## Language settings

Primary language sets the interface language and defaults to the browser
language. Content languages are checkboxes for filtering articles and sources;
all are selected by default, and the primary language always stays selected.
Selecting none is treated as selecting all. Choices are saved in this browser.

For a source with multiple language versions, Openmag shows available articles
from the primary language, or falls back to English, the original language,
then another selected language. A random final fallback stays the same while
its eligible languages remain unchanged. Multiple feeds in the chosen language
are shown together; articles from other languages in the bundle are not shown.
Latest news is limited to 1,000 articles. Source and topic views use the
complete currently available feed data rather than that limited selection.

The source sheet's column J contains the permanent ID of each feed. Column K
contains the original feed's ID for language versions and is empty for the
original. Keep IDs stable; missing or invalid IDs are reported in the updater
log. Existing hidden-source choices are migrated to bundle visibility: a bundle
is hidden if any of its previous language versions was hidden.

## RSS sources

The news updater reads source metadata and RSS URLs from the published Google
Sheet configured in `fetch_news.js`. It fetches articles only from RSS feeds;
website URLs in the fourth column link source page titles to their websites and
are not used to retrieve articles. If a website URL is missing or invalid, the
title links to the first article's origin instead. Changes take effect after the
news updater runs. A source
without an RSS URL cannot receive new articles. Only sources with available
articles appear in the sidebar. Check the update workflow's `Show failed feeds`
step for feed errors.

The optional `logo` column contains a direct HTTP(S) image URL that takes
precedence over automatic logos. The sheet may place it in column I, before
`Negative logo` (J), `ID` (K), and `Parent (original language)` (L); the
previous layout with `logo` in L is also supported during the transition.
The negative-logo setting controls the logo background. If a feed fails, a
valid manually specified logo is still applied to its retained articles.

Each successful feed update replaces that feed's previous items with the items
currently provided by the feed. If a feed fails, its previously saved items are
retained until it succeeds again. These source files are not a permanent archive
of everything previously displayed; a historical search would need separate
storage. Items without a publication date appear after dated items.

### Feed requests and caching

The updater identifies itself as
`Openmag/1.0 (+https://okffi.github.io/Openmag/; contact: openmag@okf.fi)`.
It saves feed responses and HTTP validators in a GitHub Actions cache, not in
the repository. When an entry needs refreshing, it sends available ETag and
Last-Modified validators and reuses the saved feed if the server responds
304. Feeds without validators are downloaded again when they need refreshing.
If the Actions cache is missing or evicted, the updater fetches feeds normally.

For sources without a manual logo, the updater uses an image supplied by the
RSS feed when available. Otherwise, it caches discovered favicon URLs and
missing results for 30 days in the Actions cache, then checks again. If a
recheck fails, it keeps the previously discovered URL until the next check.
Logo images remain hosted externally; they are not saved to the spreadsheet.

HTTP freshness headers determine when a cached feed can be reused; `no-cache`
requires revalidation, while `no-store`, `private`, and `Vary: *` prevent
storing it. If no HTTP freshness lifetime is provided, RSS `sy:updatePeriod`
and `sy:updateFrequency` can delay the next request. Where the HTTP lifetime
and RSS interval conflict, HTTP freshness takes precedence. The workflow runs
hourly, which also limits how often scheduled refreshes can happen. GitHub may
delay or skip scheduled runs when it is busy, so actual runs can be less frequent.
The updater does not currently support WebSub or `sy:updateBase`.
