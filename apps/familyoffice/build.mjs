#!/usr/bin/env node
// Baut die App aus src/ ohne Abhängigkeiten.
//   public/          -> Dateien für den Webserver (strenge CSP: CSS und JS als eigene Dateien)
//   dist/index.html  -> Einzeldatei für einen Vorschau-Link
// Aufruf: node build.mjs [--version <git-sha>]
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const i = process.argv.indexOf('--version');
const version = String((i > 0 && process.argv[i + 1]) || process.env.GIT_SHA || 'dev').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 40) || 'dev';
const read = (f) => readFileSync(join(here, 'src', f), 'utf8');
const body = read('body.html').trim(), css = read('style.css').trim();
const js = ['engine.js', 'content.js', 'plan.js', 'app.js'].map(read).join('\n').trim();
const hash = createHash('sha256').update(body + css + js).digest('hex').slice(0, 10);
const TITLE = 'Vermögenscheck';
const DESC = 'Vermögen, Schulden und Ziele auf einem Blatt, dazu ein vorsichtiger Plan für Rücklage, Aufteilung und Vorsorge. Ohne Anmeldung, die Daten bleiben im Browser.';
const ICON = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="12" fill="#17464e"/><path d="M15 10h34v44H15z" fill="#fff"/><path d="M22 10v44" stroke="#cf4a40" stroke-width="1.5"/><path d="M27 21h16M27 29h16M27 37h16" stroke="#17464e" stroke-width="3"/><path d="M33 45h10M33 48.5h10" stroke="#17464e" stroke-width="1.6"/></svg>';

const pub = join(here, 'public'), dist = join(here, 'dist'), w = (d, f, t) => writeFileSync(join(d, f), t + '\n');
for (const d of [pub, dist]) { rmSync(d, { recursive: true, force: true }); mkdirSync(d, { recursive: true }); }
w(pub, 'index.html', `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${TITLE} | FamilyOffice HNW</title>
<meta name="description" content="${DESC}">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="#17464e">
<link rel="icon" href="icon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="icon-180.png">
<link rel="manifest" href="manifest.webmanifest">
<link rel="preload" href="atkinson-next.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="style.css?v=${hash}">
</head>
<body>
${body}
<script src="app.js?v=${hash}"></script>
</body>
</html>`);
w(pub, 'style.css', css.replace('__FONT__', 'atkinson-next.woff2'));
w(pub, 'app.js', js);
w(pub, 'sw.js', read('sw.js').replaceAll('__HASH__', hash).trim());
w(pub, 'icon.svg', ICON);
w(pub, 'manifest.webmanifest', JSON.stringify({ name: `${TITLE} FamilyOffice HNW`, short_name: TITLE, lang: 'de', start_url: './', scope: './', display: 'standalone', background_color: '#17464e', theme_color: '#17464e', icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml' }, { src: 'icon-512.png', sizes: '512x512', type: 'image/png' }] }));
w(pub, 'robots.txt', 'User-agent: *\nDisallow: /');
w(pub, 'version.json', JSON.stringify({ app: 'familyoffice', version, hash }));
copyFileSync(join(here, 'src/fonts/atkinson-next.woff2'), join(pub, 'atkinson-next.woff2'));
for (const f of ['icon-180.png', 'icon-512.png']) copyFileSync(join(here, 'src/icons', f), join(pub, f));
copyFileSync(join(here, 'src/fonts/OFL.txt'), join(pub, 'OFL.txt'));

const font = `data:font/woff2;base64,${readFileSync(join(here, 'src/fonts/atkinson-next.woff2')).toString('base64')}`;
w(dist, 'index.html', `<!DOCTYPE html>
<html lang="de">
<head>
<meta charset="utf-8">
<title>${TITLE}</title>
<meta name="claude:search" content="Vermögenscheck auf Deutsch: Fragebogen in acht Blöcken, laufendes Vermögensblatt mit roter Randlinie und ein vorsichtiger Finanzplan mit Rücklage, Aktienanteil, Szenarien, sechs Risiken und achtzehn Vermögensthemen. Finanzplaner, Family-Office-Rechner, Vermögensübersicht für Österreich und Deutschland.">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
${css.replace('__FONT__', font)}
</style>
</head>
<body>
${body}
<script>
${js}
</script>
</body>
</html>`);
console.log(`built ${TITLE} version=${version} hash=${hash} js=${(js.length / 1024).toFixed(0)}KB`);
