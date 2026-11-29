# Openmag Feed Error Report

**Generated:** 2026-11-29
**Purpose:** Identify feeds that require manual removal or attention

---

## Summary

- **Feeds tested:** 25 missing feeds + previous 415-error feeds
- **Working (200 OK):** 23 feeds
- **Redirect (301):** 2 feeds (need URL update)
- **Broken (403+/415):** 1 feed
- **Status unknown (need investigation):** 0 feeds

---

## Feeds with Issues

### 🔴 **Requires Deletion (Access Denied)**
Explicitly blocking automated access or permanently broken:

1. **https://www.global-solutions-initiative.org/feed/** - **403 Forbidden**
   - Status: Explicitly blocks automated access
   - Action: **REMOVE SOURCE**

---

### 🟡 **Need URL Updates (301 Redirects)**
These feed URLs redirect permanently. Update the source file with the redirect target:

1. **https://www.europol.europa.eu/rss** → **https://www.europol.europa.eu/cms/api/rss/news**

2. **https://www.syke.fi/rss.xml** → **https://www.syke.fi/fi/rss.xml?q=/fi/rss.xml**

3. **https://blogs.loc.gov/digitalpreservation/feed/** → **https://blogs.loc.gov/thesignal/feed/**

4. **https://techblog.wikimedia.org/feed/** → **https://diff.wikimedia.org/feed/**

---

## ✅ Working Feeds (200 OK)

These are all operational and should appear in the menu:

- ✓ https://arcticcentre.org/en/feed/
- ✓ https://www.localfinland.fi/rss.xml
- ✓ https://european-union.europa.eu/node/309/rss_en
- ✓ https://www.kirkonulkomaanapu.fi/en/feed/
- ✓ https://finlandsinstitutet.se/feed/
- ✓ https://finncult.be/feed/
- ✓ https://finst.ee/en/feed/
- ✓ https://okm.fi/en/current-issues/-/asset_publisher/HplCdJTXh1mx/rss
- ✓ https://www.icrc.org/en/rss/general
- ✓ https://oikeusministerio.fi/en/frontpage/-/asset_publisher/arn55lSn4D8k/rss
- ✓ https://www.nkk.org/en/feed/
- ✓ https://www.nkk.org/feed/
- ✓ https://www.occrp.org/en/news/feed
- ✓ https://okfn.de/blog/rss.xml
- ✓ https://www.pik-potsdam.de/en/news/latest-news/latest-news/rss.xml
- ✓ https://finst.ee/feed/
- ✓ https://www.sipri.org/rss/combined.xml
- ✓ https://www.tacticaltech.org/rss.xml
- ✓ https://fiia.fi/en/feed
- ✓ https://finnland-institut.de/en/feed/
- ✓ https://blogs.helsinki.fi/thinkopen/category/articles-in-english/feed/
- ✓ https://fiia.fi/feed
- ✓ https://okfn.se/feed/

**If these are missing from the menu, check:**
1. Source JSON files exist for each feed
2. Bundle configuration is correct
3. Language/location filters are hiding them
4. Source names match between Google Sheet and repo

---

## Previously Reported 415 Errors

**Status:** Most are now **working (200 OK)** ✓

- ✓ https://energyandcleanair.org/feed/
- ✓ https://centrumbalticum.org/feed
- ✓ https://codata.org/feed/
- ✓ https://cultureactioneurope.org/news/feed/
- ✓ https://datafiedlife.co/feed/
- ✓ https://docomomo.fi/feed/
- ✓ https://effekt.fund/feed/
- ✓ https://elka.fi/feed/
- ✓ https://culturalfoundation.eu/feed/
- ✓ https://euvsdisinfo.eu/feed/
- ✓ https://www.fime.fi/en/feed/
- ✓ https://www.ifla.org/news/feed/
- ✓ https://www.jokes-saatio.fi/feed/
- ✓ https://www.kaospilot.dk/feed/
- ✓ https://suomenkirjastoseura.fi/kirjastolehti/feed/
- ✓ https://museoliitto.fi/feed
- ✓ https://okfn.se/feed/
- ✓ https://pedaali.fi/feed/
- ✓ https://rauhankasvatus.fi/feed/
- ✓ https://suomenkirjastoseura.fi/feed/
- ✓ https://www.fime.fi/feed/
- ✓ https://www.sverigesmuseer.se/feed/
- ✓ https://fpc.org.uk/feed/
- ✓ https://www.tutuseura.fi/feed/
- ✓ https://www.tutkiva.fi/feed/
- ✓ https://www.ichgovernance.com/feed/
- ✓ https://villakaro.org/feed/
- ✓ https://wikimediasverige.wordpress.com/feed/
- ✓ https://yknuoret.fi/feed/
- ✓ https://ykspilkkuviis.fi/feed/

🟡 **1 Broken Feed:**
- ✗ https://www.global-solutions-initiative.org/feed/ (403 Forbidden)

**Recommendation:** Clear `failed_feeds.txt` and re-run feed fetch to populate fresh data.

---

## Recommendations

### Immediate Actions:

1. **Delete:**
   - Remove source for `www.global-solutions-initiative.org` (403 Forbidden)

2. **Update URLs (301 Redirects):**
   - Find and update these 4 feeds to their redirect targets:
     - `www.europol.europa.eu/rss`
     - `www.syke.fi/rss.xml`
     - `blogs.loc.gov/digitalpreservation/feed/`
     - `techblog.wikimedia.org/feed/`

3. **Investigate Missing Feeds:**
   - For the working feeds (200 OK) not appearing in menu:
     - Check if bundled/hidden by design
     - Verify source JSON files exist
     - Check filters not blocking them

4. **Clear Error Log:**
   - Delete or truncate `failed_feeds.txt` after removing problematic sources
   - Re-run feed fetch to get fresh status

---

## Testing Command

To verify any feed manually:
```bash
curl -I -L \
  -H "User-Agent: Openmag/1.0 (+https://okffi.github.io/Openmag/; contact: openmag@okf.fi)" \
  -H "Accept: application/rss+xml, application/atom+xml, application/xml, text/xml, */*" \
  "FEED_URL_HERE"
```
