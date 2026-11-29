# Mobile Layout Fixes

## Changes Made

### 1. **Centered Logo and Logotype on Mobile** (index.html, style.css)
- When the sidebar is collapsed on mobile (<650px), the logo and site name now center in the header
- The header uses `justify-content: center` and `.header-left` uses absolute positioning with `left: 50%` and `transform: translateX(-50%)`

### 2. **Vertically Centered Hamburger Button** (style.css)
- The hamburger menu button (`#sidebar-toggle`) now uses:
  - `top: 50%` with `transform: translateY(-50%)` for vertical centering
  - Increased padding-left to 60px to accommodate the centered button
  - Uses flexbox alignment for precise centering

### 3. **Overlay Backdrop for Menu** (index.html, style.css)
- Added a new `.sidebar-overlay` element that appears when the mobile menu is open
- Semi-transparent dark overlay (`rgba(0, 0, 0, 0.3)`) covers the page
- Clicking the overlay closes the menu (non-intrusive close method)

### 4. **Close Menu Without Selection** (app.js, index.html)
- Added `closeSidebar()` function that closes the menu and hides the overlay
- Overlay has `onclick="closeSidebar()"` to allow closing by tapping outside the menu
- Menu also closes automatically when navigating to categories, sources, or bookmarks
- Updated all navigation handlers to properly close the overlay on mobile

### 5. **Mobile Sidebar Behavior** (style.css)
- On mobile (<650px), sidebar now uses `transform: translateX(-100%)` for smooth slide-in animation
- Opens with `transform: translateX(0)`
- Maintains smooth 0.4s transition for consistent animations

## Files Modified

1. **index.html**
   - Added overlay div: `<div id="sidebar-overlay" class="sidebar-overlay" onclick="closeSidebar()"></div>`
   - Added aria-label to hamburger button for accessibility

2. **style.css**
   - Updated `#sidebar-toggle` with vertical centering
   - Updated mobile media query for header centering
   - Added `.sidebar-overlay` styles
   - Updated `.sidebar` mobile behavior with transform-based animation

3. **app.js**
   - Updated `toggleSidebar()` to manage overlay visibility
   - Added new `closeSidebar()` function
   - Updated all navigation functions to close overlay on mobile
   - Exported `closeSidebar` to window for HTML onclick access

## Testing

All changes preserve desktop behavior (>650px) while improving mobile UX:
- ✓ Logo centers on mobile
- ✓ Hamburger aligns in vertical middle
- ✓ Clicking overlay closes menu
- ✓ Navigating closes menu automatically
- ✓ Desktop layout unchanged
