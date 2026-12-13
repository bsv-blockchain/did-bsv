import { VERSION } from './index.js'

const docs = 'https://bsvblockchain.com/docs/did/'
const repo = 'https://github.com/bsv-blockchain/did-bsv'
const current = '/1.0/identifiers/did:bsv:665e37443a885965495a123608fbf518832b54474974371a8904c11f8782aec2'
const first = current + '?versionId=ed3f3e7f2593aa1e809441138ccad66fff6020afcb3b15e906c4dfb80cab5019'

// Embed the product site's BSV mark so the page needs no external resources.
const mark = `<svg aria-hidden="true" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64" width="64" height="64">
  <rect width="64" height="64" fill="#003FFF"/>
  <g transform="translate(6.2726 25.5606) scale(0.858580)">
    <path d="M13.7902 7.27336C15.0503 6.63307 15.7596 5.52661 15.7596 4.16352C15.7596 2.51193 14.915 0.542972 10.892 0.542972H0V14.6147H11.793C14.8355 14.6147 16.5805 13.1828 16.5805 10.6864C16.5805 9.02517 15.6195 7.85443 13.7908 7.27336H13.7902ZM3.12885 2.89661H10.1517C12.3917 2.89661 12.6507 3.90488 12.6507 4.66361C12.6507 5.87434 11.8098 6.48831 10.1517 6.48831H3.12885V2.89661ZM10.9526 12.2605H3.12885V8.57216H10.9526C12.0468 8.57216 13.3511 8.88851 13.3511 10.3969C13.3511 11.6683 12.5891 12.26 10.9526 12.26V12.2605ZM56.7954 0.542972L48.8879 14.6147H44.8581L36.9502 0.542972H40.3407L46.8928 12.2524L53.4248 0.542972H56.7954ZM35.7254 10.5512C35.7254 14.4937 31.2949 14.9994 27.4351 14.9994C24.499 14.9994 21.6087 14.6866 19.3418 14.1333V11.6415C19.6978 11.7539 20.0916 11.8592 20.5213 11.9563C22.4301 12.3881 25.015 12.6457 27.4351 12.6457C31.6519 12.6457 32.516 11.8394 32.516 10.6287C32.516 9.20081 31.5239 8.99328 27.2803 8.72654L26.4773 8.66884C20.7688 8.33325 18.7442 7.18478 18.7442 4.27943C18.7442 1.53251 21.3449 0.197266 26.6943 0.197266C29.5872 0.197266 32.6729 0.635093 34.9555 1.36852V3.83351C33.0352 2.91837 29.1807 2.5509 26.4741 2.5509C22.7097 2.5509 21.9536 3.21245 21.9536 4.27943C21.9536 5.62986 22.8724 6.00341 26.8701 6.27774L27.711 6.33545C32.6797 6.67812 35.7249 7.06533 35.7249 10.5517L35.7254 10.5512Z" fill="#FFFFFF"/>
  </g>
</svg>`

/** Serve a useful index even when scripts are disabled or the chain source is offline. */
export function resolverPage(network?: string): string {
  const main = network === 'main'
  const label = main ? 'Mainnet' : network === 'test' ? 'Testnet' : network === 'stn' ? 'STN' : 'Network unspecified'
  const example = main ? current : '/1.0/methods'
  const routes = [
    ['/1.0/identifiers/{did}', 'Resolve the current DID document', main ? current : ''],
    ['/1.0/identifiers/{did}?versionId={txid}', 'Select a version by document transaction ID', main ? first : ''],
    ['/1.0/methods', 'List supported DID methods', '/1.0/methods'],
    ['/1.0/properties', 'Read Universal Resolver driver properties', '/1.0/properties'],
    ['/health', 'Check the chain source and block height', '/health'],
  ] as const

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>did:bsv resolver</title>
<style>
  :root {
    color-scheme: light dark;
    --bg: #fff; --ink: #111b31; --muted: #4c5c73; --rule: #dce3ec;
    --blue: #003ee5; --soft: #eef4ff; --button: #003fff;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0c111c; --ink: #f0f4fc; --muted: #abbad0; --rule: #2b374b;
      --blue: #91b5ff; --soft: #152342; --button: #2355ed;
    }
  }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--bg); color: var(--ink); font: 16px/1.55 system-ui, sans-serif; }
  header, main, footer { max-width: 59rem; margin: auto; padding-inline: clamp(1rem, 4vw, 2rem); }
  header, nav, .brand, .meta, .actions, .bar, footer { display: flex; align-items: center; gap: 1.25rem; flex-wrap: wrap; }
  header, footer, .bar { justify-content: space-between; }
  header { padding-block: 1.15rem; }
  a { color: var(--blue); text-decoration: none; }
  a:hover { text-decoration: underline; text-underline-offset: .18em; }
  :focus-visible { outline: 3px solid var(--blue); outline-offset: 4px; }
  .brand { gap: .65rem; font-weight: 680; letter-spacing: -.035em; font-size: 1.1rem; color: var(--ink); }
  .brand svg { width: 2.2rem; height: 2.2rem; border-radius: 8px; }
  nav a, .meta, footer { color: var(--muted); font-size: .9rem; }
  nav a, .actions a, aside a { font-weight: 600; }
  .intro { border-top: 1px solid var(--rule); padding-top: 2.5rem; }
  h1, h2, p, pre { margin: 0; }
  h1 { font-size: clamp(2.1rem, 6vw, 3rem); line-height: 1.1; letter-spacing: -.035em; }
  h2 { font-size: 1.3rem; letter-spacing: -.03em; }
  .meta { gap: .85rem; margin-bottom: .9rem; font-size: .82rem; font-weight: 550; }
  .network, .verb { background: var(--soft); color: var(--blue); font-weight: 650; }
  .network { padding: .15rem .65rem; border-radius: 1rem; }
  .intro p, aside p { margin-top: .8rem; max-width: 42rem; color: var(--muted); }
  .intro p { font-size: 1.075rem; }
  .actions { margin-block: 1.4rem; gap: 1.2rem; font-size: .925rem; }
  .primary { background: var(--button); padding: .7rem 1.1rem; border-radius: .5rem; color: white; }
  .primary:hover { background: #0035c6; text-decoration: none; }
  .primary span { margin-left: .45rem; }
  .sample { background: #111d35; border-radius: .7rem; color: #f6f9ff; border: 1px solid #2a3853; }
  .bar { padding: .55rem 1rem; color: #cad6ea; border-bottom: 1px solid #2b3850; font-size: .84rem; }
  button { font: inherit; color: inherit; cursor: pointer; background: none; border: 0; padding: .35rem; }
  button:hover { color: white; }
  button:focus-visible { outline-color: #a8c7ff; }
  button svg { vertical-align: -.2em; margin-right: .35rem; }
  pre, code, .verb { font: .865rem/1.6 ui-monospace, SFMono-Regular, Consolas, monospace; overflow-wrap: anywhere; }
  pre { padding: 1rem 1.2rem; white-space: pre-wrap; }
  pre span:first-child { color: #8bdfff; }
  .endpoints { margin-top: 2.2rem; }
  table { width: 100%; border-collapse: collapse; margin: .75rem 0; font-size: .93rem; text-align: left; }
  td, th { padding: .85rem .4rem; border-bottom: 1px solid var(--rule); }
  th { font-size: .8rem; font-weight: 600; }
  td, th, .hint { color: var(--muted); }
  .request { display: flex; align-items: baseline; gap: .85rem; color: var(--ink); }
  .verb { flex: none; font-size: .75rem; font-weight: 700; border-radius: .3rem; padding: .18rem .45rem; }
  .hint { font-size: .875rem; }
  aside { border-left: 3px solid var(--blue); padding-left: 1.15rem; margin: 2.3rem 0; }
  aside h2 { font-size: 1.075rem; }
  aside p { margin-top: .25rem; font-size: .95rem; }
  footer { padding-block: 1.4rem 2rem; border-top: 1px solid var(--rule); font-size: .825rem; }
  @media (max-width: 48rem) {
    header, footer { gap: .7rem; }
    nav { gap: 1rem; }
    .intro { padding-top: 1.75rem; }
    .actions { gap: 1rem; }
    table, tbody, tr, td { display: block; }
    thead { position: absolute; width: 1px; height: 1px; overflow: hidden; clip-path: inset(50%); }
    tr { padding: .8rem 0; border-bottom: 1px solid var(--rule); }
    td { padding: 0; border: 0; }
    td + td { padding-top: .25rem; font-size: .88rem; }
    .bar { padding: .45rem .75rem; }
    pre { padding: .85rem; }
    pre code { word-break: break-all; }
  }
</style>
</head>
<body>
<header>
  <a class="brand" href="https://bsvblockchain.com/did">${mark}BSV Blockchain</a>
  <nav aria-label="Resources">
    <a href="${docs}">Specification</a>
    <a href="${docs}overview/">Docs</a>
    <a href="${repo}">GitHub <span aria-hidden="true">↗</span></a>
  </nav>
</header>
<main>
  <section class="intro" aria-labelledby="title">
    <div class="meta"><span class="network">${label}</span> Resolver v${VERSION}</div>
    <h1 id="title">did:bsv Resolver</h1>
    <p>Look up a decentralised identifier on BSV. Read its current or previous DID documents and check whether the identifier is still active.</p>
    <div class="actions">
      <a class="primary" href="${example}">${main ? 'Resolve example DID' : 'View supported methods'}<span aria-hidden="true">↗</span></a>
      <a href="${docs}guides/hosted-resolver/">API guide <span aria-hidden="true">→</span></a>
    </div>
    <div class="sample">
      <div class="bar">
        <span id="language">Example request</span>
        <button id="copy" type="button" hidden>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4"><rect x="5.5" y="5.5" width="9" height="9" rx="1.5"/><path d="M10.5 4V3A1.5 1.5 0 0 0 9 1.5H3A1.5 1.5 0 0 0 1.5 3v6A1.5 1.5 0 0 0 3 10.5h1"/></svg><span aria-live="polite">Copy</span>
        </button>
      </div>
      <pre><code id="command"><span>GET</span> <span id="target">${example.replace('/identifiers/', '/identifiers/<wbr>')}</span></code></pre>
    </div>
  </section>

  <section class="endpoints" aria-labelledby="endpoints">
    <h2 id="endpoints">API endpoints</h2>
    <table aria-labelledby="endpoints">
      <thead><tr><th scope="col">Request</th><th scope="col">Description</th></tr></thead>
      <tbody>
        ${routes.map(([path, description, href]) => `<tr>
          <td><div class="request"><span class="verb">GET</span><code>${href ? `<a href="${href}">${path}</a>` : path}</code></div></td>
          <td>${description}</td>
        </tr>`).join('\n        ')}
      </tbody>
    </table>
    <p class="hint">Check <code>didDocumentMetadata.deactivated</code> even when a historical request returns HTTP 200.</p>
  </section>

  <aside>
    <h2><a href="${docs}guides/self-hosting/">Run your own resolver <span aria-hidden="true">→</span></a></h2>
    <p>Switch to any compatible resolver on the same network. Your DID, keys and transaction history stay the same.</p>
  </aside>
</main>
<footer>
  <span>Reference implementation maintained by the BSV Association</span>
  <a href="${repo}/blob/main/LICENSE">Apache 2.0 licence</a>
</footer>
<script>
  const command = document.getElementById('command')
  const copy = document.getElementById('copy')
  // Use the browser's origin without credentials, query strings or fragments.
  if (/^https?:$/.test(location.protocol) && !location.origin.includes("'")) {
    document.getElementById('language').textContent = 'cURL'
    command.firstElementChild.textContent = 'curl -sS'
    const target = document.getElementById('target')
    target.prepend("'" + location.origin)
    target.append("'")
    copy.hidden = !navigator.clipboard
    let reset
    copy.addEventListener('click', async () => {
      const label = copy.querySelector('span')
      try {
        await navigator.clipboard.writeText(command.textContent)
        label.textContent = 'Copied'
      } catch {
        const selection = window.getSelection()
        selection.selectAllChildren(command)
        label.textContent = 'Copy manually'
      }
      clearTimeout(reset)
      reset = setTimeout(() => { label.textContent = 'Copy' }, 2500)
    })
  }
</script>
</body>
</html>
`
}
