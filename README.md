<h1>
  <img src="./logo.png" alt="eQuantDB Logo" width="45" align="left">
  eQuantDB - Community Edition
</h1>

A browser-based trading journal with performance analytics, trading accounts, trade notes, screenshots, sample data and spreadsheet imports.

## Getting started

No registration, backend, database server or API keys are required.

### GitHub Pages

Upload the contents of this folder to your repository. In Settings → Pages, select Deploy from a branch, then `main` and `/ (root)`. Open the published URL.

### Local development

Run `python -m http.server 8000` (or `py -m http.server 8000` on Windows) in this folder and open http://localhost:8000.

## Features

Dashboard with trading calendar, Trades with strategy and commission fields, and a combined Performance page with reports, date filters, CSV export and interactive charts. Includes glass header, settings and footer, responsive auto-fit tables and instrument logos.

## Data and privacy

Journal records, screenshots and preferences are stored in IndexedDB in your browser, not on a journal server. Storage is specific to the browser profile and website origin. Clearing site data, private browsing, storage eviction or device failure may cause data loss. Export JSON backups regularly under Settings → Data & Backups. Use one editing tab at a time to avoid conflicting changes. JSON backups contain your journal data in readable form; keep them private.

The application loads Chart.js from jsDelivr for Performance charts, SheetJS from jsDelivr for spreadsheet imports, symbol images from TradingView and historical currency conversion rates from Frankfurter. These services may receive ordinary network metadata and the requested symbols or currency/date parameters. They are not journal storage services. Internet access is needed for those resources; exchange-rate estimates may be used when rates are unavailable.

## Credits & Attributions

The eQuantDB logo incorporates a pie chart icon created by Magnific and obtained from Flaticon.

[Trend icons created by Magnific - Flaticon](https://www.flaticon.com/free-icons/trend)

[Original icon](https://www.flaticon.com/free-icon/pie-chart_5038440) · [Flaticon Terms of Use](https://www.flaticon.com/legal)

The third-party icon remains subject to its original licence and is excluded from any software licence applied to this project. No ownership of the original icon is claimed.

## Licence

MIT for original project code, subject to any applicable upstream licences. Third-party libraries, logos and trademarks remain subject to their respective terms. SheetJS Community Edition is Apache-2.0 licensed. Before publishing, verify rights to any upstream code and included artwork.

## Disclaimer

For informational purposes only. Calculated performance may differ from broker statements. Trading involves risk; past performance does not guarantee future results.
