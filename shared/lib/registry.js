// The challenge's official list of open agentic websites (docs/agentic_websites.md in
// cognizant-ai-labs/agentic-web) as a discovery source. It is a Markdown table whose first
// column is each site's URL. Listing a site there proves nothing: every origin read from it
// still has to publish an A2A agent card signed by its own did:web key before the buyer
// negotiates with it (Sourcing.inspect). Dependency-free; runs in the browser and in Node.

export const OFFICIAL_REGISTRY_URL = 'https://raw.githubusercontent.com/cognizant-ai-labs/agentic-web/main/docs/agentic_websites.md';
export const OFFICIAL_REGISTRY_PAGE = 'https://github.com/cognizant-ai-labs/agentic-web/blob/main/docs/agentic_websites.md';

/**
 * @param {string} markdown the list's Markdown
 * @returns {{origin:string, name:string}[]} one entry per distinct https origin, in list order
 */
export function parseRegistry(markdown) {
  const out = [];
  const seen = new Set();
  for (const line of String(markdown || '').split('\n')) {
    if (!line.trim().startsWith('|')) continue;
    const cells = line.split('|').slice(1, -1).map((c) => c.trim());
    if (cells.length < 2) continue;
    let url;
    try { url = new URL(cells[0]); } catch { continue; }
    if (url.protocol !== 'https:' || seen.has(url.origin)) continue;
    seen.add(url.origin);
    out.push({ origin: url.origin, name: cells[1] });
  }
  return out;
}
