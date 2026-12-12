"""Publish the method at the site root while keeping Markdown and edit links intact."""

from html import escape
from urllib.parse import urljoin

from mkdocs.structure.files import File


def on_files(files, config):
    # MkDocs resolves links by source path and builds navigation, search and
    # canonical URLs from the destination. Only change the published paths.
    for page in list(files.documentation_pages()):
        previous = page.dest_uri
        if page.src_uri == "README.md":
            page.name = "overview"
            page.dest_uri = "overview/index.html"
            continue
        if page.src_uri == "spec/did-bsv.md":
            page.name = "index"
            page.dest_uri = "index.html"
        elif page.src_uri.startswith("docs/"):
            page.dest_uri = "guides/" + previous.removeprefix("docs/")
        else:
            continue

        # GitHub Pages serves static files. Redirect old bookmarks and retain
        # section links without adding duplicate pages to navigation or search.
        target = escape(urljoin(config.site_url, page.url))
        files.append(File.generated(config, previous, content=f"""<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>did:bsv documentation has moved</title>
<link rel="canonical" href="{target}">
<script>
  const target = document.querySelector('link[rel=canonical]').href
  location.replace(target + location.search + location.hash)
</script>
<noscript><meta http-equiv="refresh" content="0;url={target}"></noscript>
</head><body><a href="{target}">Open the did:bsv documentation</a></body></html>
"""))
