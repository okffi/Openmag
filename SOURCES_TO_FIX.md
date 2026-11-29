# Sources Requiring Manual Action

## 🔴 Delete These Sources (403 Forbidden)

**Global Solutions Initiative** appears in 2 source files. Delete the main source:

```bash
rm sources/global_solutions_initiative.json
```

Also check bundle file (may contain other sources):
```
sources/bundle_474c4f2d454e2d3465343532643738.json
```

---

## 🟡 Update These Source URLs (301 Redirects)

### 1. ✏️ Europol
**File:** `sources/europol.json`

Update `rssUrl` from:
```
https://www.europol.europa.eu/rss
```

To:
```
https://www.europol.europa.eu/cms/api/rss/news
```

---

### 2. 🔍 Digital Preservation Blog (Library of Congress)
**Files:** 
- `sources/the_signal__digital_preservation.json`
- `sources/the_harvard_library_innovation_lab.json`
- Bundles: `bundle_5448452d454e2d3639316638363930.json`, etc.

Update `rssUrl` from:
```
https://blogs.loc.gov/digitalpreservation/feed/
```

To:
```
https://blogs.loc.gov/thesignal/feed/
```

---

### 3. 📚 Wikimedia Techblog
**Files:**
- `sources/wikimedia_techblog.json`
- `sources/__wm_techblog__.json`
- Bundles: `bundle_57494b2d454e2d3136613737326233.json`

Update `rssUrl` from:
```
https://techblog.wikimedia.org/feed/
```

To:
```
https://diff.wikimedia.org/feed/
```

---

### 4. ⚠️ SYKE (Finnish Environmental Institute)
**Status:** Not found in current sources
- May be missing entirely (bundled/removed)
- Or appears under different URL that's not a 301

**If you find it, update from:**
```
https://www.syke.fi/rss.xml
```

**To:**
```
https://www.syke.fi/fi/rss.xml?q=/fi/rss.xml
```

---

## ✅ All Other Feeds are Working (200 OK)

The 23 feeds from your "missing" list are all accessible. If not in menu:
- Check source JSON files exist
- Verify bundle configuration
- Check language/location filters
- Confirm source names match

---

## 🔧 Commands to Find & Edit

```bash
# View Europol source
cat sources/europol.json

# Find Digital Preservation sources
grep -l "blogs.loc.gov" sources/*.json

# Find Wikimedia sources  
grep -l "wikimedia" sources/*.json

# Find all sources by domain
grep -r "www.europol.europa.eu" sources/
```


