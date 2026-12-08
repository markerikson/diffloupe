import { createBrowserHistory, type ParsedPath, type RouterHistory } from "@tanstack/react-router";

/** Parses the route from the fragment alone: `#/runs/x?stop=y` → path `/runs/x`, search `?stop=y`. */
export function parseHashRoute(hash: string): ParsedPath {
  const raw = hash.replace(/^#/, "");
  const href = raw.startsWith("/") ? raw : `/${raw}`;
  const hashAt = href.indexOf("#", 1);
  const beforeHash = hashAt === -1 ? href : href.slice(0, hashAt);
  const searchAt = beforeHash.indexOf("?");
  return {
    href,
    pathname: searchAt === -1 ? beforeHash : beforeHash.slice(0, searchAt),
    search: searchAt === -1 ? "" : beforeHash.slice(searchAt),
    hash: hashAt === -1 ? "" : href.slice(hashAt),
  };
}

/**
 * Like the router's hash history, but the page's own query string stays out of
 * the route. Signed download URLs put their query there.
 */
export function createViewerHistory(): RouterHistory {
  return createBrowserHistory({
    parseLocation: () => ({
      ...parseHashRoute(window.location.hash),
      state: { __TSR_index: 0, ...window.history.state },
    }),
    createHref: (href) => `${window.location.pathname}${window.location.search}#${href}`,
  });
}
