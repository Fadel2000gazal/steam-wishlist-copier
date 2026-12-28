// VIBE CODED: an AI (Claude) wrote this code from the owner's ideas. MIT License.
//
// Runs at document_start, in the page's own JS world (not the extension's
// isolated world), BEFORE the wishlist page's own scripts run. It replaces
// window.IntersectionObserver with a version that reports every observed
// element as fully visible on a short interval. Infinite-scroll lists like
// Steam's wishlist typically watch a sentinel element near the bottom of
// the currently-loaded batch with an IntersectionObserver and fetch more
// once it "comes into view" — this tricks that mechanism into firing
// continuously, so the page loads its entire dataset on its own without
// needing the tab to actually be visible/rendering at full speed (which
// Chrome throttles for background tabs).
(function () {
  // Only in the tab the extension opens itself, not when you visit a wishlist.
  if (location.hash !== "#wishlist-copier") return;
  if (window.__wishlistCopierIOPatched) return;
  window.__wishlistCopierIOPatched = true;

  function FakeIntersectionObserver(callback) {
    const targets = new Set();
    const timer = setInterval(() => {
      if (targets.size === 0) return;
      const entries = [];
      targets.forEach((target) => {
        let rect = {};
        try {
          rect = target.getBoundingClientRect();
        } catch (e) {}
        entries.push({
          target,
          isIntersecting: true,
          intersectionRatio: 1,
          boundingClientRect: rect,
          intersectionRect: rect,
          rootBounds: null,
          time: performance.now(),
        });
      });
      try {
        callback(entries, instance);
      } catch (e) {}
    }, 350);

    const instance = {
      observe(target) {
        targets.add(target);
      },
      unobserve(target) {
        targets.delete(target);
      },
      disconnect() {
        targets.clear();
        clearInterval(timer);
      },
      takeRecords() {
        return [];
      },
    };
    return instance;
  }

  window.IntersectionObserver = FakeIntersectionObserver;
})();
